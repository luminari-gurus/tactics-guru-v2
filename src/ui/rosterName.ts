export const rosterName = (id: string) => id.replace(/_boss$/, '').replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase());
