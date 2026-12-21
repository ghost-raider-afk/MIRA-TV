// The production app has one writer process. Serialize administrative writes
// whose correctness depends on screen draft references, through DB COMMIT or
// the final asset unlink. Player reads and asset uploads never enter this queue.
let referenceOperations = Promise.resolve();

export function withRenderReferenceWrite(work) {
  const operation = referenceOperations.then(work);
  referenceOperations = operation.then(() => undefined, () => undefined);
  return operation;
}

export function withRenderReferenceTransaction(store, run) {
  return withRenderReferenceWrite(() => store.transaction(run));
}
