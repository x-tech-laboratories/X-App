// X-App's developer documentation: the pages in this folder and the API reference made from the source.
import { define_site } from "@x-tech-laboratories/x-app/site/model";

export default define_site({
  title: "X-App",
  content: ".",
  css: ["@x-tech-laboratories/halon/halon-tokens.css", "@x-tech-laboratories/halon/halon.css", "@x-tech-laboratories/halon/site.css"],
  reference: { source: "../src", base: "reference", package: "@x-tech-laboratories/x-app" },
});
