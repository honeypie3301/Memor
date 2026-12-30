export function downloadWindowsBuilder(): void {
  const link = document.createElement('a');
  link.href = './build_memor_tauri.bat';
  link.download = 'build_memor_tauri.bat';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
