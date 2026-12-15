import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/** Phone: write the text to a cache file and open the system share sheet. Returns a message to show, or null. */
export async function saveOrShare(name: string, content: string, mimeType: string, title: string): Promise<string | null> {
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  await file.write(content);
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: title });
    return null;
  }
  return `Gespeichert: ${file.uri}`;
}
