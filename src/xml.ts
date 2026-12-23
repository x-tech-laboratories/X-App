// A small XML reader without a dependency, for a tool's report such as nmap's: one document read into elements as
// Python's ElementTree holds them, the five named entities and character references unescaped, CDATA kept as text.

// One element as ElementTree holds it: its text is what comes before its first child.
export interface XmlElement {
  tag: string;
  attrib: Record<string, string>;
  text: string | null;
  children: XmlElement[];
}

export class XmlParseError extends Error {}

const entities: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function unescape_xml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name.startsWith("#x")) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    if (Object.hasOwn(entities, name)) return entities[name]!;
    throw new XmlParseError(`undefined entity ${whole}`);
  });
}

// Parses one XML document as ElementTree.fromstring does, throwing XmlParseError on anything malformed or unfinished.
export function parse_xml(source: string): XmlElement {
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let index = 0;
  const add_text = (text: string): void => {
    const current = stack.at(-1);
    if (current === undefined) {
      if (text.trim()) throw new XmlParseError("text outside the document element");
      return;
    }
    if (current.children.length === 0) current.text = (current.text ?? "") + unescape_xml(text);
  };
  while (index < source.length) {
    const open = source.indexOf("<", index);
    if (open === -1) {
      add_text(source.slice(index));
      break;
    }
    if (open > index) add_text(source.slice(index, open));
    if (source.startsWith("<?", open)) {
      const end = source.indexOf("?>", open);
      if (end === -1) throw new XmlParseError("unclosed processing instruction");
      index = end + 2;
    } else if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open);
      if (end === -1) throw new XmlParseError("unclosed comment");
      index = end + 3;
    } else if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open);
      if (end === -1) throw new XmlParseError("unclosed CDATA section");
      const current = stack.at(-1);
      if (current === undefined) throw new XmlParseError("text outside the document element");
      if (current.children.length === 0) current.text = (current.text ?? "") + source.slice(open + 9, end);
      index = end + 3;
    } else if (source.startsWith("<!", open)) {
      const end = source.indexOf(">", open);
      if (end === -1) throw new XmlParseError("unclosed declaration");
      index = end + 1;
    } else if (source.startsWith("</", open)) {
      const end = source.indexOf(">", open);
      if (end === -1) throw new XmlParseError("unclosed end tag");
      const tag = source.slice(open + 2, end).trim();
      const current = stack.pop();
      if (current === undefined || current.tag !== tag) throw new XmlParseError(`mismatched tag ${tag}`);
      index = end + 1;
    } else {
      const tag_match = /^<([A-Za-z_:][\w:.-]*)/.exec(source.slice(open, open + 200));
      if (tag_match === null) throw new XmlParseError("not well-formed");
      let cursor = open + tag_match[0].length;
      const attrib: Record<string, string> = {};
      const attribute = /\s*([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/y;
      let self_closing = false;
      for (;;) {
        attribute.lastIndex = cursor;
        const found = attribute.exec(source);
        if (found !== null) {
          attrib[found[1]!] = unescape_xml((found[3] ?? found[4] ?? "").replace(/[\t\n\r]/g, " "));
          cursor = attribute.lastIndex;
          continue;
        }
        const rest = /\s*(\/?)>/y;
        rest.lastIndex = cursor;
        const closing = rest.exec(source);
        if (closing === null) throw new XmlParseError("not well-formed");
        self_closing = closing[1] === "/";
        cursor = rest.lastIndex;
        break;
      }
      const element: XmlElement = { tag: tag_match[1]!, attrib, text: null, children: [] };
      const parent = stack.at(-1);
      if (parent !== undefined) parent.children.push(element);
      else if (root !== null) throw new XmlParseError("junk after document element");
      else root = element;
      if (!self_closing) stack.push(element);
      index = cursor;
    }
  }
  if (root === null) throw new XmlParseError("no element found");
  if (stack.length > 0) throw new XmlParseError("no element found");
  return root;
}

// The first child element with a tag, or undefined.
export function xml_child(element: XmlElement, tag: string): XmlElement | undefined {
  return element.children.find((child) => child.tag === tag);
}

// Every child element with a tag, in order.
export function xml_children(element: XmlElement, tag: string): XmlElement[] {
  return element.children.filter((child) => child.tag === tag);
}
