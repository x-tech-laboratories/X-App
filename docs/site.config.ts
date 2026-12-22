// X-App's developer documentation: the pages in this folder and the API reference made from the source.
import { define_site } from "@x-tech-laboratories/x-app/site/model";

export default define_site({
  title: "X-App",
  content: ".",
  css: ["@x-tech-laboratories/halon/halon-tokens.css", "@x-tech-laboratories/halon/halon.css", "@x-tech-laboratories/halon/site.css"],
  // The API reference's group is added after these entries, as every mount the sidebar does not place is.
  sidebar: [
    { slug: "" },
    { label: "Guides", autogenerate: { directory: "guides" } },
    { slug: "connecting" },
    { slug: "ui-design" },
    { slug: "decisions" },
    {
      label: "Plans",
      collapsed: true,
      items: [{ slug: "x-app-plan" }, { slug: "low-code" }, { slug: "low-code-inventory" }, { slug: "conformance-plan" }, { slug: "tracker-plan" }],
    },
  ],
  reference: { source: "../src", base: "reference", package: "@x-tech-laboratories/x-app" },
});
