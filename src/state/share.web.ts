/** Browser: download the text as a file. Returns a message to show, or null. */
export async function saveOrShare(name: string, content: string, mimeType: string, _title: string): Promise<string | null> {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return `Heruntergeladen: ${name}`;
}
