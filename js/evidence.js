// Graded surface photos, kept in IndexedDB on this device. They are never uploaded.
const DATABASE = "rasd-evidence", STORE = "photos";

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

/**
 * Photo store. `getFactory` may throw or return nothing when the browser blocks storage; every call then rejects,
 * and the caller keeps the photo in memory for the session.
 */
export function createEvidenceStore(getFactory) {
  let opening = null;
  const open = () => {
    opening ??= new Promise((resolve, reject) => {
      const request = getFactory().open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
      request.onsuccess = () => {
        request.result.onversionchange = () => { request.result.close(); opening = null; };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("blocked"));
    }).catch((error) => { opening = null; throw error; });
    return opening;
  };
  /** Runs `work` in one transaction and resolves once it is on disk, not just accepted. */
  const write = async (work) => {
    const transaction = (await open()).transaction(STORE, "readwrite");
    const done = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
    work(transaction.objectStore(STORE));
    await done;
  };
  return {
    /** Oldest first. */
    all: async () => (await settled((await open()).transaction(STORE).objectStore(STORE).getAll()))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    add: (photo) => write((store) => store.put(photo)),
    remove: (id) => write((store) => store.delete(id)),
    /** Hands the guest's photos to the account that has just signed in. */
    claim: (ownerId) => write((store) => {
      store.openCursor().onsuccess = ({ target: { result: cursor } }) => {
        if (!cursor) return;
        if (cursor.value.ownerId === null) cursor.update({ ...cursor.value, ownerId });
        cursor.continue();
      };
    }),
  };
}

export const photosAt = (photos, assetId, point) => photos.filter((photo) => photo.assetId === assetId && photo.point === point);
/** The newest photo of each inspection point. */
export const latestPhotos = (photos) => [...new Map(photos.map((photo) => [`${photo.assetId}:${photo.point}`, photo])).values()];
