/** A stand-in for the browser's `DataTransfer`, which jsdom does not have. */
export function dragData(entries: Record<string, string> = {}) {
  const store = new Map(Object.entries(entries));
  return {
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? '',
    get types() {
      return [...store.keys()];
    },
    effectAllowed: '',
    dropEffect: '',
  };
}
