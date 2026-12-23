// Settings → About: which build of the app answers, as its daemon or server says (get_about), with a line to copy, and
// a note when this page's own build differs, as a desktop window left open across an update can.

import { useEffect, useState } from "react";

import { CopyButton } from "../../web/react/copy_button.tsx";
import { SettingRow } from "../../web/react/layout.tsx";
import { about_line, page_build_stamp, short_commit, unknown_text, type About, type BuildStamp } from "../about.ts";
import { phone_daemon_words, type PhoneDaemonCheck } from "../../phone_daemon_protocol.ts";

export const about_text = {
  heading: "About",
  hint: "Which build of the app this is, for a question or a bug report.",
  version: "Version",
  build: "Build",
  x_app: "X-App",
  license: "Licence",
  source: "Source code",
  copy: "Copy",
  copy_title: "Copy the version, build and commit in one line",
  copied: "Copied.",
  page_differs: (page: string) => `This window was built from ${page}; reload it to match.`,
  failed: "Could not ask which build answers.",
  phone_daemon: "Daemon",
};

// The build number and commit in words, such as "Build 70, commit abc1234".
export function build_words(stamp: Pick<BuildStamp, "build" | "commit" | "dirty">): string {
  return `Build ${stamp.build ?? unknown_text}, commit ${short_commit(stamp)}`;
}

// The page's stamp when it differs from the answering build's; null when it matches or the page has none.
export function differing_page(about: BuildStamp, page: BuildStamp | null): BuildStamp | null {
  if (!page) return null;
  return page.commit !== about.commit || page.dirty !== about.dirty || page.build !== about.build ? page : null;
}

export function AboutRows({ read, page = page_build_stamp(), phone_daemon }: { read: () => Promise<About>; page?: BuildStamp | null; phone_daemon?: PhoneDaemonCheck | undefined }) {
  const [about, set_about] = useState<About | null>(null);
  const [failed, set_failed] = useState(false);
  useEffect(() => {
    let live = true;
    // A host older than get_about, or one that throws at once, is the same failure as one that answers with an error.
    Promise.resolve().then(read).then((answer) => live && set_about(answer), () => live && set_failed(true));
    return () => {
      live = false;
    };
  }, [read]);

  if (failed) return <p className="setting-hint">{about_text.failed}</p>;
  if (!about) return null;
  const page_differs = differing_page(about, page);
  return (
    <>
      <SettingRow label={about_text.version}>
        <span className="setting-actions">{`${about.name} ${about.version}`}</span>
      </SettingRow>
      <SettingRow label={about_text.build} hint={page_differs ? about_text.page_differs(build_words(page_differs).replace(/^Build/, "build")) : undefined}>
        <span className="setting-actions">
          <span>{build_words(about)}</span>
          <CopyButton text={about_line(about)} label={about_text.copy} title={about_text.copy_title} copied_text={about_text.copied} />
        </span>
      </SettingRow>
      {phone_daemon && (
        <SettingRow label={about_text.phone_daemon}>
          <span className={phone_daemon.answered ? "setting-actions" : "setting-actions tone-bad"}>{phone_daemon_words(phone_daemon)}</span>
        </SettingRow>
      )}
      <SettingRow label={about_text.x_app}>
        <span className="setting-actions">{about.x_app_version ?? unknown_text}</span>
      </SettingRow>
      <SettingRow label={about_text.license}>
        <span className="setting-actions">{about.license ?? unknown_text}</span>
      </SettingRow>
      {about.repository && (
        <SettingRow label={about_text.source}>
          <span className="setting-actions"><a href={about.repository} target="_blank" rel="noreferrer">{about.repository.replace(/^https?:\/\//, "")}</a></span>
        </SettingRow>
      )}
    </>
  );
}
