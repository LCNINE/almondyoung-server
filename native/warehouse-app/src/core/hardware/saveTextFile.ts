import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';

export async function saveTextFile(
  defaultName: string,
  text: string
): Promise<boolean> {
  const path = await save({
    defaultPath: defaultName,
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });

  if (!path) {
    return false;
  }

  await writeTextFile(path, text);

  return true;
}
