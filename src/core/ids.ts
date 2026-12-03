/** UUID generated on the client (records can be created offline and merged later). */
export const newId = (): string => crypto.randomUUID()

export const nowIso = (): string => new Date().toISOString()
