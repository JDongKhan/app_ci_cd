const ALLOWED_TAGS = new Set([
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "UL",
  "OL",
  "LI",
  "P",
  "BR",
  "A",
  "H1",
  "H2",
  "H3",
  "H4",
  "BLOCKQUOTE",
  "CODE",
  "PRE",
  "SPAN"
]);

const DROP_TAGS = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED"]);
const URL_RE = /https?:\/\/[^\s<>"']+/gi;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function splitTrailing(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = "";

  while (/[.,;:!?)]$/.test(url)) {
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }

  return { url, trailing };
}

export function sanitizeHtml(value: string): string {
  if (!value) return "";
  if (typeof window === "undefined") return value;

  const doc = new DOMParser().parseFromString(value, "text/html");

  for (const element of Array.from(doc.body.querySelectorAll("*"))) {
    if (DROP_TAGS.has(element.tagName)) {
      element.remove();
      continue;
    }

    if (!ALLOWED_TAGS.has(element.tagName)) {
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }

    for (const attr of Array.from(element.attributes)) {
      const name = attr.name.toLowerCase();
      const keep = element.tagName === "A" && (name === "href" || name === "title");
      if (!keep) {
        element.removeAttribute(attr.name);
      }
    }

    if (element.tagName === "A") {
      const href = element.getAttribute("href") ?? "";
      if (!/^(https?:|mailto:|#)/i.test(href)) {
        element.removeAttribute("href");
      }
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noopener noreferrer");
    }
  }

  return doc.body.innerHTML;
}

// 把文本节点里的 URL 转成可点击链接，跳过已有链接和代码块
function linkifyHtml(value: string): string {
  if (!value) return "";
  if (typeof window === "undefined") return value;

  const doc = new DOMParser().parseFromString(value, "text/html");
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];

  while (walker.nextNode()) {
    textNodes.push(walker.currentNode as Text);
  }

  for (const node of textNodes) {
    const parent = node.parentElement;
    if (!parent || ["A", "CODE", "PRE"].includes(parent.tagName)) continue;

    const text = node.nodeValue ?? "";
    URL_RE.lastIndex = 0;
    if (!URL_RE.test(text)) continue;

    URL_RE.lastIndex = 0;
    const fragment = doc.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = URL_RE.exec(text))) {
      const index = match.index;
      const { url, trailing } = splitTrailing(match[0]);

      if (index > lastIndex) {
        fragment.appendChild(doc.createTextNode(text.slice(lastIndex, index)));
      }

      const anchor = doc.createElement("a");
      anchor.setAttribute("href", url);
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      anchor.textContent = url;
      fragment.appendChild(anchor);

      if (trailing) {
        fragment.appendChild(doc.createTextNode(trailing));
      }

      lastIndex = index + match[0].length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(doc.createTextNode(text.slice(lastIndex)));
    }

    node.parentNode?.replaceChild(fragment, node);
  }

  return doc.body.innerHTML;
}

// 纯文本（评论等）：转义后保留换行，并把 URL 变成链接
export function linkifyText(value: string): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  return linkifyHtml(escapeHtml(raw).replace(/\n/g, "<br>"));
}

// 兼容历史纯文本描述：有标签按富文本清洗，没有标签则保留换行
export function descriptionHtml(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";

  if (/<[a-z][\s\S]*>/i.test(raw)) {
    return linkifyHtml(sanitizeHtml(raw));
  }

  return linkifyText(raw);
}
