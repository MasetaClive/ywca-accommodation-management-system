export async function downloadJournal(request, shiftId, format = 'internal', save = saveJournalFile) {
  const file = await request(`/end-of-shift/journals/${shiftId}/download?format=${format}`);
  save(file);
  return file.filename;
}
export function saveJournalFile(file) {
  const url = URL.createObjectURL(new Blob([file.content], { type: file.mediaType }));
  const link = document.createElement('a');
  link.href = url; link.download = file.filename; document.body.appendChild(link);
  link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
