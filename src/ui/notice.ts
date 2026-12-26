/** Status text. A failure also takes the shared warning mark, so it does not rest on wording or colour alone. */
export function setNotice(node: HTMLElement, text: string, failed = false) {
  node.classList.toggle('notice', failed);
  node.classList.toggle('notice-harm', failed);
  node.textContent = text;
}
