/** Browser-only tests retain localStorage; desktop settings are shared through atomic files. */
export const preferences = {
  getItem(key: string): string | null {
    return window.spark?.preferences ? window.spark.preferences.getItem(key) : localStorage.getItem(key)
  },
  setItem(key: string, value: string) {
    if (window.spark?.preferences) window.spark.preferences.setItem(key, value)
    else localStorage.setItem(key, value)
  },
  removeItem(key: string) {
    if (window.spark?.preferences) window.spark.preferences.removeItem(key)
    else localStorage.removeItem(key)
  }
}
