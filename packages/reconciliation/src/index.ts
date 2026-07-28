export type ListedSourceObject = {
  bucket: string;
  key: string;
  contentLength: number;
  etag: string | undefined;
  versionId: string | undefined;
  lastModified: Date | undefined;
};

export type RegisteredObject = {
  documentVersionId: string;
  bucket: string;
  key: string;
  contentLength: number;
  etag: string | undefined;
  versionId: string | undefined;
};

export type ReconciliationDecision =
  | {
      kind: "discovered";
      object: ListedSourceObject;
    }
  | {
      kind: "changed";
      object: ListedSourceObject;
      registered: RegisteredObject;
      changedFields: string[];
    }
  | {
      kind: "unchanged";
      object: ListedSourceObject;
      registered: RegisteredObject;
    }
  | {
      kind: "deleted";
      registered: RegisteredObject;
    };

export type ReconciliationSummary = {
  discovered: number;
  changed: number;
  unchanged: number;
  deleted: number;
};

export function compareObjectPage(input: {
  listedObjects: readonly ListedSourceObject[];
  registeredObjects: readonly RegisteredObject[];
}): ReconciliationDecision[] {
  const registeredByIdentity = new Map<string, RegisteredObject>();
  const listedIdentities = new Set<string>();

  for (const registered of input.registeredObjects) {
    registeredByIdentity.set(objectIdentity(registered), registered);
  }

  const decisions: ReconciliationDecision[] = [];

  for (const object of input.listedObjects) {
    const identity = objectIdentity(object);
    listedIdentities.add(identity);
    const registered = registeredByIdentity.get(identity);

    if (registered === undefined) {
      decisions.push({ kind: "discovered", object });
      continue;
    }

    const changedFields = changedObjectFields(object, registered);

    if (changedFields.length > 0) {
      decisions.push({
        kind: "changed",
        object,
        registered,
        changedFields,
      });
      continue;
    }

    decisions.push({
      kind: "unchanged",
      object,
      registered,
    });
  }

  for (const registered of input.registeredObjects) {
    if (!listedIdentities.has(objectIdentity(registered))) {
      decisions.push({
        kind: "deleted",
        registered,
      });
    }
  }

  return decisions;
}

export function summarizeReconciliation(decisions: readonly ReconciliationDecision[]): ReconciliationSummary {
  const summary = {
    discovered: 0,
    changed: 0,
    unchanged: 0,
    deleted: 0,
  };

  for (const decision of decisions) {
    summary[decision.kind] += 1;
  }

  return summary;
}

function objectIdentity(input: { bucket: string; key: string }): string {
  if (input.bucket.trim().length === 0 || input.key.trim().length === 0) {
    throw new Error("object bucket and key must not be blank");
  }

  return `${input.bucket}\u0000${input.key}`;
}

function changedObjectFields(object: ListedSourceObject, registered: RegisteredObject): string[] {
  const fields: string[] = [];

  if (object.contentLength !== registered.contentLength) {
    fields.push("contentLength");
  }

  if (object.etag !== registered.etag) {
    fields.push("etag");
  }

  if (object.versionId !== registered.versionId) {
    fields.push("versionId");
  }

  return fields;
}
