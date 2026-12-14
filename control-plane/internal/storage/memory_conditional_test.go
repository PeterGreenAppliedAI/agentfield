package storage

// DevMesh: conditional memory writes on real bbolt (COVERAGE_RECORD_DESIGN.md §3b, the owner's Part G §2).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/Agent-Field/agentfield/control-plane/pkg/types"
	"github.com/boltdb/bolt"

	"github.com/stretchr/testify/require"
)

func condMemory(key, op, data string) *types.Memory {
	return &types.Memory{Scope: "global", ScopeID: "global", Key: key, Data: json.RawMessage(data), OperationID: op}
}

func conflictOf(t *testing.T, err error) *RevisionConflictError {
	t.Helper()
	var c *RevisionConflictError
	require.True(t, errors.As(err, &c), "want a revision conflict, got %v", err)
	return c
}

// P-8: creating a record that doesn't exist commits at revision 1; creating it again conflicts.
func TestConditionalCreate(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	m := condMemory("coverage/o/r", "op-1", `{"v":1}`)
	require.NoError(t, ls.SetMemoryConditional(ctx, m, 0))
	require.Equal(t, int64(1), m.Revision)

	c := conflictOf(t, ls.SetMemoryConditional(ctx, condMemory("coverage/o/r", "op-2", `{"v":2}`), 0))
	require.Equal(t, int64(1), c.Current)
	require.Equal(t, "op-1", c.OperationID)
	got, err := ls.GetMemory(ctx, "global", "global", "coverage/o/r")
	require.NoError(t, err)
	require.JSONEq(t, `{"v":1}`, string(got.Data))
	require.True(t, got.Conditional)
}

// P-1: concurrent writes with the same expected revision: exactly one commits.
func TestConcurrentConditionalWritesOneWins(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	require.NoError(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-0", `0`), 0))
	var wg sync.WaitGroup
	var mu sync.Mutex
	wins, conflicts := 0, 0
	for i := 0; i < 32; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			err := ls.SetMemoryConditional(ctx, condMemory("k", fmt.Sprintf("op-%d", i+1), fmt.Sprint(i+1)), 1)
			mu.Lock()
			defer mu.Unlock()
			if err == nil {
				wins++
			} else if conflictOf(t, err) != nil {
				conflicts++
			}
		}(i)
	}
	wg.Wait()
	require.Equal(t, 1, wins)
	require.Equal(t, 31, conflicts)
	got, err := ls.GetMemory(ctx, "global", "global", "k")
	require.NoError(t, err)
	require.Equal(t, int64(2), got.Revision)
}

// P-2 and P-5: a write that arrives after another committed is rejected; a resend of a committed write is not applied
// twice and shows its own operation as current.
func TestDelayedAndResentWritesAreRejected(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	require.NoError(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-0", `"zero"`), 0))
	require.NoError(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-a", `"a"`), 1))

	c := conflictOf(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-b", `"b"`), 1)) // delayed, stale
	require.Equal(t, int64(2), c.Current)
	require.Equal(t, "op-a", c.OperationID)

	c = conflictOf(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-a", `"a"`), 1)) // the identical resend
	require.Equal(t, "op-a", c.OperationID)                                            // committed: it is current
	got, err := ls.GetMemory(ctx, "global", "global", "k")
	require.NoError(t, err)
	require.Equal(t, int64(2), got.Revision)
	require.JSONEq(t, `"a"`, string(got.Data))
}

// P-9: a conditional record can't be set or deleted unconditionally.
func TestConditionalRecordRefusesUnconditionalWrites(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	require.NoError(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-0", `"kept"`), 0))
	require.ErrorIs(t, ls.SetMemory(ctx, condMemory("k", "", `"overwritten"`)), ErrConditionalRecord)
	require.ErrorIs(t, ls.DeleteMemory(ctx, "global", "global", "k"), ErrConditionalRecord)
	got, err := ls.GetMemory(ctx, "global", "global", "k")
	require.NoError(t, err)
	require.JSONEq(t, `"kept"`, string(got.Data))
	require.Equal(t, int64(1), got.Revision)
}

// P1, P7: unconditional writes keep working and advance the revision; a record written before revisions is revision 1.
func TestUnconditionalWritesAdvanceTheRevision(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	m := condMemory("plain", "", `1`)
	require.NoError(t, ls.SetMemory(ctx, m))
	require.Equal(t, int64(1), m.Revision)
	require.NoError(t, ls.SetMemory(ctx, condMemory("plain", "", `2`)))
	got, err := ls.GetMemory(ctx, "global", "global", "plain")
	require.NoError(t, err)
	require.Equal(t, int64(2), got.Revision)
	require.False(t, got.Conditional)
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", "plain"))

	// a value stored before this change has no revision field
	require.NoError(t, ls.kvStore.Update(func(tx *bolt.Tx) error {
		return tx.Bucket([]byte("global")).Put([]byte("global:legacy"), []byte(`{"scope":"global","scope_id":"global","key":"legacy","data":"old"}`))
	}))
	got, err = ls.GetMemory(ctx, "global", "global", "legacy")
	require.NoError(t, err)
	require.Equal(t, int64(1), got.Revision)
	// W2: a conditional write never applies to an ordinary record, whatever revision it names
	require.ErrorIs(t, ls.SetMemoryConditional(ctx, condMemory("legacy", "op-x", `"new"`), 0), ErrNotConditional)
	require.ErrorIs(t, ls.SetMemoryConditional(ctx, condMemory("legacy", "op-x", `"new"`), 1), ErrNotConditional)

	// the review's case (revision 3, finding 2): read an ordinary record at revision 1, delete it, recreate it with other
	// data (revision 1 again); the delayed conditional write naming revision 1 is refused, and the new data stays
	require.NoError(t, ls.SetMemory(ctx, condMemory("re", "", `"first"`)))
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", "re"))
	require.NoError(t, ls.SetMemory(ctx, condMemory("re", "", `"recreated"`)))
	require.ErrorIs(t, ls.SetMemoryConditional(ctx, condMemory("re", "op-late", `"stale"`), 1), ErrNotConditional)
	got, err = ls.GetMemory(ctx, "global", "global", "re")
	require.NoError(t, err)
	raw, err := json.Marshal(got.Data)
	require.NoError(t, err)
	require.JSONEq(t, `"recreated"`, string(raw))
}

// P-7: a missing key is ErrMemoryNotFound; a storage failure is not.
func TestMissingIsDistinctFromFailure(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	_, err := ls.GetMemory(ctx, "global", "global", "absent")
	require.ErrorIs(t, err, ErrMemoryNotFound)
	_, err = ls.GetMemory(ctx, "no-such-scope", "x", "k")
	require.Error(t, err)
	require.False(t, errors.Is(err, ErrMemoryNotFound), "a storage failure must not read as not found")

	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	require.Error(t, ls.SetMemoryConditional(cancelled, condMemory("k", "op", `1`), 0))
	_, err = ls.GetMemory(ctx, "global", "global", "k")
	require.ErrorIs(t, err, ErrMemoryNotFound) // the cancelled write wrote nothing
}

// P-6: after the store is closed and reopened (a server restart), the committed record and its revision are read back.
func TestCommittedRecordSurvivesRestart(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := StorageConfig{Mode: "local", Local: LocalStorageConfig{
		DatabasePath: filepath.Join(dir, "agentfield.db"), KVStorePath: filepath.Join(dir, "agentfield.bolt")}}
	open := func() *LocalStorage {
		ls := NewLocalStorage(LocalStorageConfig{})
		require.NoError(t, ls.Initialize(ctx, cfg))
		return ls
	}
	ls := open()
	require.NoError(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-0", `"one"`), 0))
	require.NoError(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-1", `"two"`), 1))
	require.NoError(t, ls.Close(ctx))

	ls = open()
	defer ls.Close(ctx)
	got, err := ls.GetMemory(ctx, "global", "global", "k")
	require.NoError(t, err)
	require.Equal(t, int64(2), got.Revision)
	require.Equal(t, "op-1", got.OperationID)
	require.True(t, got.Conditional)
	require.JSONEq(t, `"two"`, string(got.Data))
	conflictOf(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-late", `"stale"`), 1))
}

// P5: storage modes without the transaction refuse conditional writes.
func TestPostgresModeRefusesConditionalWrites(t *testing.T) {
	ls := &LocalStorage{mode: "postgres"}
	require.ErrorIs(t, ls.SetMemoryConditional(context.Background(), condMemory("k", "op", `1`), 0), ErrConditionalUnsupported)
}

// Candidate 93 revision 4, finding 1: a deleted key's revisions never repeat. Read an ordinary record at revision 1, delay
// a conditional write naming 1, delete the record and create it again conditionally: the new record is above the deleted
// one's revisions, so the delayed write conflicts and the new data stays. An ordinary recreation continues above it too, a
// second delete keeps the highest, another scope keeps its own, and the history survives closing and reopening the store.
func TestDeletedKeysRevisionsNeverRepeat(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	cfg := StorageConfig{Mode: "local", Local: LocalStorageConfig{
		DatabasePath: filepath.Join(dir, "agentfield.db"), KVStorePath: filepath.Join(dir, "agentfield.bolt")}}
	open := func() *LocalStorage {
		ls := NewLocalStorage(LocalStorageConfig{})
		require.NoError(t, ls.Initialize(ctx, cfg))
		return ls
	}
	ls := open()
	require.NoError(t, ls.SetMemory(ctx, condMemory("k", "", `"first"`)))
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", "k"))
	m := condMemory("k", "op-new", `"recreated"`)
	require.NoError(t, ls.SetMemoryConditional(ctx, m, 0)) // a missing key still matches expected 0
	require.Equal(t, int64(2), m.Revision)
	c := conflictOf(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-late", `"stale"`), 1))
	require.Equal(t, int64(2), c.Current)
	got, err := ls.GetMemory(ctx, "global", "global", "k")
	require.NoError(t, err)
	raw, err := json.Marshal(got.Data)
	require.NoError(t, err)
	require.JSONEq(t, `"recreated"`, string(raw))

	// ordinary: delete at revision 3, recreate at 4; delete again, the floor stays the highest
	for _, v := range []string{`1`, `2`, `3`} {
		require.NoError(t, ls.SetMemory(ctx, condMemory("p", "", v)))
	}
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", "p"))
	p := condMemory("p", "", `4`)
	require.NoError(t, ls.SetMemory(ctx, p))
	require.Equal(t, int64(4), p.Revision)
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", "p"))
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", "p")) // deleting a missing key keeps the floor

	// another scope with the same key has its own history; a key never deleted starts at 1
	s := &types.Memory{Scope: "session", ScopeID: "global", Key: "p", Data: json.RawMessage(`0`), OperationID: "op-s"}
	require.NoError(t, ls.SetMemoryConditional(ctx, s, 0))
	require.Equal(t, int64(1), s.Revision)

	// the history survives closing and reopening the store
	require.NoError(t, ls.Close(ctx))
	ls = open()
	defer ls.Close(ctx)
	p = condMemory("p", "", `5`)
	require.NoError(t, ls.SetMemory(ctx, p))
	require.Equal(t, int64(5), p.Revision)
	conflictOf(t, ls.SetMemoryConditional(ctx, condMemory("k", "op-later", `"stale"`), 1))
}

// Increment 1 review: any key the scope accepts stays deletable. The history is kept under the record's own key, so a
// record whose stored key is at bbolt's 32,768-byte limit is deleted (and its history kept) like any other.
func TestTheLongestKeyStaysDeletable(t *testing.T) {
	ls, ctx := setupLocalStorage(t)
	key := strings.Repeat("k", bolt.MaxKeySize-len("global:"))
	m := condMemory(key, "", `"v"`)
	require.NoError(t, ls.SetMemory(ctx, m))
	require.NoError(t, ls.DeleteMemory(ctx, "global", "global", key))
	_, err := ls.GetMemory(ctx, "global", "global", key)
	require.ErrorIs(t, err, ErrMemoryNotFound)
	again := condMemory(key, "op-1", `"w"`)
	require.NoError(t, ls.SetMemoryConditional(ctx, again, 0))
	require.Equal(t, int64(2), again.Revision)
}
