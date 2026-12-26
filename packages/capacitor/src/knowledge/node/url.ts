export const pathToFileURL = (path: string) =>
  new URL(`file://${path.split('/').map(encodeURIComponent).join('/')}`);
