/**
 * Opens a PDF in a new tab. The tab is opened before the PDF is fetched (inside the click), so browsers do not
 * treat it as a pop-up; if it is blocked anyway the PDF is downloaded instead.
 */
export async function openPdf(load: () => Promise<Blob>, filename: string): Promise<'tab' | 'download'> {
  const tab = window.open('', '_blank');
  try {
    const blob = await load();
    const url = URL.createObjectURL(blob.type ? blob : new Blob([blob], { type: 'application/pdf' }));
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
      return 'tab';
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    return 'download';
  } catch (err) {
    tab?.close();
    throw err;
  }
}
