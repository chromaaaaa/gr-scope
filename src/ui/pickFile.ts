import { File } from 'expo-file-system';

/** Let the user choose a text file. Returns null when cancelled. */
export async function pickTextFile(): Promise<{ name: string; text: string } | null> {
  const res = await File.pickFileAsync({ mimeTypes: ['text/csv', 'text/comma-separated-values', 'text/plain', '*/*'] });
  if (res.canceled) return null;
  return { name: res.result.name, text: await res.result.text() };
}
