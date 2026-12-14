package handlers

// DevMesh: conditional memory writes over HTTP, on real local storage (COVERAGE_RECORD_DESIGN.md §3b; Part G §2).

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Agent-Field/agentfield/control-plane/internal/storage"
	"github.com/Agent-Field/agentfield/control-plane/pkg/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func realMemoryStorage(t *testing.T) *storage.LocalStorage {
	t.Helper()
	dir := t.TempDir()
	ls := storage.NewLocalStorage(storage.LocalStorageConfig{})
	err := ls.Initialize(context.Background(), storage.StorageConfig{Mode: "local", Local: storage.LocalStorageConfig{
		DatabasePath: filepath.Join(dir, "agentfield.db"), KVStorePath: filepath.Join(dir, "agentfield.bolt")}})
	if err != nil && strings.Contains(strings.ToLower(err.Error()), "fts5") {
		t.Skip("sqlite3 without FTS5")
	}
	require.NoError(t, err)
	t.Cleanup(func() { _ = ls.Close(context.Background()) })
	return ls
}

func memoryRouter(s MemoryStorage, wrap func(gin.HandlerFunc) gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	if wrap == nil {
		wrap = func(h gin.HandlerFunc) gin.HandlerFunc { return h }
	}
	r.POST("/api/v1/memory/set", wrap(SetMemoryHandler(s)))
	r.POST("/api/v1/memory/set-if", wrap(SetMemoryConditionalHandler(s)))
	r.POST("/api/v1/memory/get", GetMemoryHandler(s))
	r.POST("/api/v1/memory/delete", DeleteMemoryHandler(s))
	return r
}

func post(t *testing.T, r http.Handler, path, body string) (int, map[string]any) {
	t.Helper()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	out := map[string]any{}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func cset(v string, expected int, op string) string {
	b, _ := json.Marshal(map[string]any{"key": "coverage/o/r", "scope": "global", "data": map[string]any{"v": v},
		"expected_revision": expected, "operation_id": op})
	return string(b)
}

// P2, P3, P-8, P-9 over HTTP: create, conflict, refusal of unconditional writes, distinct not-found.
func TestConditionalWritesOverHTTP(t *testing.T) {
	r := memoryRouter(realMemoryStorage(t), nil)
	code, _ := post(t, r, "/api/v1/memory/get", `{"key":"coverage/o/r","scope":"global"}`)
	require.Equal(t, http.StatusNotFound, code)

	code, out := post(t, r, "/api/v1/memory/set-if", cset("one", 0, "op-1"))
	require.Equal(t, http.StatusOK, code, out)
	require.Equal(t, float64(1), out["revision"])

	code, out = post(t, r, "/api/v1/memory/set-if", cset("stale", 0, "op-2"))
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "revision_conflict", out["error"])
	require.Equal(t, float64(1), out["current_revision"])
	require.Equal(t, "op-1", out["current_operation_id"])

	code, out = post(t, r, "/api/v1/memory/set", `{"key":"coverage/o/r","scope":"global","data":{"v":"bypass"}}`)
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "conditional_record", out["error"])
	code, out = post(t, r, "/api/v1/memory/delete", `{"key":"coverage/o/r","scope":"global"}`)
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "conditional_record", out["error"])

	code, out = post(t, r, "/api/v1/memory/set-if", `{"key":"coverage/o/r","scope":"global","data":1,"expected_revision":1}`)
	require.Equal(t, http.StatusBadRequest, code, out) // no operation id
	code, out = post(t, r, "/api/v1/memory/set-if", `{"key":"coverage/o/r","scope":"global","data":1,"operation_id":"x"}`)
	require.Equal(t, http.StatusBadRequest, code, out) // no expected revision
	// W1: the ordinary path refuses a conditional request instead of applying it unconditionally
	code, out = post(t, r, "/api/v1/memory/set", cset("via-set", 1, "op-3"))
	require.Equal(t, http.StatusBadRequest, code, out)

	code, out = post(t, r, "/api/v1/memory/get", `{"key":"coverage/o/r","scope":"global"}`)
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, float64(1), out["revision"])
	require.Equal(t, map[string]any{"v": "one"}, out["data"])
}

type failingGet struct{ *memoryStorageStub }

func (f failingGet) GetMemory(ctx context.Context, scope, scopeID, key string) (*types.Memory, error) {
	return nil, errors.New("disk unavailable")
}

// P-7, P5: a storage failure on read is 500, never 404; storage without conditional writes refuses them (501).
func TestFailedReadsAndUnsupportedStorage(t *testing.T) {
	r := memoryRouter(failingGet{newMemoryStorageStub()}, nil)
	code, _ := post(t, r, "/api/v1/memory/get", `{"key":"k","scope":"global"}`)
	require.Equal(t, http.StatusInternalServerError, code)

	r = memoryRouter(newMemoryStorageStub(), nil)
	code, out := post(t, r, "/api/v1/memory/set-if", cset("x", 0, "op"))
	require.Equal(t, http.StatusNotImplemented, code, out)
}

// P-3 and P-4: a client that times out has an ambiguous outcome. Resending the identical request settles it: a conflict
// naming our own operation means the original committed; a commit means it never had. Either way it applies once.
func TestTimedOutWritesAreSettledByResending(t *testing.T) {
	ls := realMemoryStorage(t)
	var mu sync.Mutex
	first, mode := true, ""
	arm := func(m string) { mu.Lock(); first, mode = true, m; mu.Unlock() }
	wrap := func(h gin.HandlerFunc) gin.HandlerFunc {
		return func(c *gin.Context) {
			mu.Lock()
			now, m := first, mode
			first = false
			mu.Unlock()
			if now {
				switch m {
				case "commits-late-answer": // the write commits, the answer arrives after the client gave up
					h(c)
					time.Sleep(300 * time.Millisecond)
					return
				case "never-commits": // the request stalls before storage and is abandoned
					time.Sleep(300 * time.Millisecond)
					c.AbortWithStatus(http.StatusServiceUnavailable)
					return
				}
			}
			h(c)
		}
	}
	srv := httptest.NewServer(memoryRouter(ls, wrap))
	defer srv.Close()
	send := func(timeout time.Duration, body string) (int, map[string]any, error) {
		cl := &http.Client{Timeout: timeout}
		resp, err := cl.Post(srv.URL+"/api/v1/memory/set-if", "application/json", bytes.NewBufferString(body))
		if err != nil {
			return 0, nil, err
		}
		defer resp.Body.Close()
		out := map[string]any{}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out, nil
	}
	get := func() *types.Memory {
		m, err := ls.GetMemory(context.Background(), "global", "global", "coverage/o/r")
		require.NoError(t, err)
		return m
	}

	// P-3: commits, answer lost
	arm("commits-late-answer")
	_, _, err := send(100*time.Millisecond, cset("one", 0, "op-a"))
	require.Error(t, err) // timed out: ambiguous
	time.Sleep(350 * time.Millisecond)
	code, out, err := send(5*time.Second, cset("one", 0, "op-a"))
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "op-a", out["current_operation_id"]) // ours is current: committed
	require.Equal(t, int64(1), get().Revision)            // and only once

	// P-4: never commits
	arm("never-commits")
	_, _, err = send(100*time.Millisecond, cset("two", 1, "op-b"))
	require.Error(t, err)
	require.Equal(t, int64(1), get().Revision)
	code, out, err = send(5*time.Second, cset("two", 1, "op-b"))
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, code, out)
	require.Equal(t, int64(2), get().Revision)

	// P-5: the stale original, arriving now, can't overwrite
	code, _, err = send(5*time.Second, cset("stale", 1, "op-late"))
	require.NoError(t, err)
	require.Equal(t, http.StatusConflict, code)
	require.Equal(t, "op-b", get().OperationID)
}

// W2: a conditional write never applies to an existing ordinary record (whose revisions restart when it is deleted and
// recreated); W1: a server without /set-if writes nothing for it (here: the route doesn't exist, 404).
func TestConditionalWritesNeedAConditionalRecord(t *testing.T) {
	ls := realMemoryStorage(t)
	r := memoryRouter(ls, nil)
	code, out := post(t, r, "/api/v1/memory/set", `{"key":"coverage/o/r","scope":"global","data":{"v":"ordinary"}}`)
	require.Equal(t, http.StatusOK, code, out)
	for _, expected := range []int{0, 1} {
		code, out = post(t, r, "/api/v1/memory/set-if", cset("x", expected, "op"))
		require.Equal(t, http.StatusConflict, code, out)
	}
	code, out = post(t, r, "/api/v1/memory/get", `{"key":"coverage/o/r","scope":"global"}`)
	require.Equal(t, map[string]any{"v": "ordinary"}, out["data"])
	require.Nil(t, out["conditional"])

	gin.SetMode(gin.TestMode)
	old := gin.New()
	old.POST("/api/v1/memory/set", SetMemoryHandler(ls))
	code, _ = post(t, old, "/api/v1/memory/set-if", strings.Replace(cset("y", 0, "op"), "coverage/o/r", "coverage/o/q", 1))
	require.Equal(t, http.StatusNotFound, code)
	_, err := ls.GetMemory(context.Background(), "global", "global", "coverage/o/q")
	require.ErrorIs(t, err, storage.ErrMemoryNotFound)
}

// W3: the unscoped (hierarchical) read answers 500 when a storage read fails, never 404.
func TestUnscopedFailedReadsAreNotNotFound(t *testing.T) {
	r := memoryRouter(failingGet{newMemoryStorageStub()}, nil)
	code, _ := post(t, r, "/api/v1/memory/get", `{"key":"k"}`)
	require.Equal(t, http.StatusInternalServerError, code)
}
