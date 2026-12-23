import { describe, expect, it } from "vitest";

import { parse_xml, xml_child, xml_children, XmlParseError } from "../src/xml.ts";

describe("xml", () => {
  it("reads elements, attributes, text before the first child, entities and CDATA", () => {
    const root = parse_xml(`<?xml version="1.0"?>
<!DOCTYPE nmaprun>
<!-- a scan -->
<nmaprun scanner="nmap" args='-sV &amp; more'>
  <host><address addr="10.0.0.1" addrtype="ipv4"/><status state="up"/></host>
  <host><address addr="10.0.0.2"/></host>
  <script id="vulners" output="a&#10;b&#x41;">&lt;ok&gt;<![CDATA[<raw> & text]]></script>
</nmaprun>`);
    expect(root.tag).toBe("nmaprun");
    expect(root.attrib).toEqual({ scanner: "nmap", args: "-sV & more" });
    expect(xml_children(root, "host").map((host) => xml_child(host, "address")?.attrib.addr)).toEqual(["10.0.0.1", "10.0.0.2"]);
    const script = xml_child(root, "script")!;
    expect(script.attrib.output).toBe("a\nbA");
    expect(script.text).toBe("<ok><raw> & text");
    expect(root.text).toBe("\n  ");
  });

  it("refuses what is malformed or unfinished", () => {
    for (const source of ["", "text", "<a>", "<a></b>", "<a/><b/>", "<a>&nope;</a>", "<a x=1/>", "<a><![CDATA[x</a>", "<!-- open"]) {
      expect(() => parse_xml(source), source).toThrow(XmlParseError);
    }
  });
});
