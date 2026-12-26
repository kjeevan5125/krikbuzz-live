/** Small safe wrapper. Storage can be full, blocked or empty, and none of that should break the page. */
export const store = {
  get<T>(key: string): T | null {
    try { return JSON.parse(localStorage.getItem(`krikbuzz:${key}`) ?? 'null'); } catch { return null; }
  },
  set(key: string, value: unknown) {
    try { value === null ? localStorage.removeItem(`krikbuzz:${key}`) : localStorage.setItem(`krikbuzz:${key}`, JSON.stringify(value)); } catch { /* not essential */ }
  },
};
