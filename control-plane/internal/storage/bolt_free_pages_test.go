package storage

import (
	"path/filepath"
	"testing"

	bolt "go.etcd.io/bbolt"
)

// DevMesh, 24 Dec 2026: boltdb/bolt v1.3.1 lost the last id of a free list over 65,534 each time it opened the file, so every
// restart leaked a page and the installer's backup check refused the file.
func TestBoltKeepsEveryFreePageAcrossRestarts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "free.bolt")
	open := func() *bolt.DB {
		t.Helper()
		db, err := bolt.Open(path, 0o600, &bolt.Options{NoSync: true})
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open()
	if err := db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucket([]byte("big"))
		if err != nil {
			return err
		}
		return b.Put([]byte("k"), make([]byte, 70000*4096))
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Update(func(tx *bolt.Tx) error { return tx.DeleteBucket([]byte("big")) }); err != nil {
		t.Fatal(err)
	}
	for restart := range 3 {
		if err := db.Update(func(tx *bolt.Tx) error { _, err := tx.CreateBucketIfNotExists([]byte{'a' + byte(restart)}); return err }); err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		db = open()
		if err := db.View(func(tx *bolt.Tx) error {
			for e := range tx.Check() {
				t.Errorf("after restart %d: %v", restart+1, e)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
}
