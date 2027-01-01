# Instructions for AI agents

## X-Tech standards

- Follow the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
  [Design Guidelines](https://x-tech-laboratories.github.io/standards/design/), whose source is `src/content/docs/standards/`
  in [x-tech-laboratories.github.io](https://github.com/x-tech-laboratories/x-tech-laboratories.github.io). Ask before
  changing either, since a change applies to every X-app.
- **Look in X-App before building anything.** Before adding a feature, widget, helper or style, search X-App itself for it: the
  module table in its [README](https://github.com/x-tech-laboratories/X-App#readme), its
  [guides](https://github.com/x-tech-laboratories/X-App/tree/main/docs/guides), its source, by what the thing does and
  not only by name, and [its decisions](https://github.com/x-tech-laboratories/X-App/blob/main/docs/decisions.md). Do the same in
  [Halon](https://github.com/x-tech-laboratories/Halon) for styling. Search `origin/main` after a `git fetch`, since a local
  checkout may be weeks behind.
  Use what is there; where it falls short, extend it, and move what overlaps onto one version.
- **Take a library before writing your own.** Where neither has it, use a maintained third-party library or tool and add
  only the code needed to reach parity. Write from scratch only when nothing fits.
- **Keep it minimal.** Follow [Minimalism](https://x-tech-laboratories.github.io/standards/minimalism/): the smallest
  change that does the job, nothing added that the task does not need, and what can go is removed. Name the small part
  of the work that carries the goal, do that, and leave the rest out as fluff.
- **Say which kind of missing it is.** Report a gap as one of: not in X-App; in X-App but not connected to the app; or
  connected but broken. Name the file that shows it. "Missing" alone hides what is already built.
- **An app's code is only its own subject.** Anything another app could use belongs here, or in Halon for styling, with
  tests, a README row and its guide.

## CI

- Push commits to `main` directly; there are no pull requests, no merge queue and no required checks.
- CI runs once, on the push. When a run fails, fix the cause in the next commit.
- Add no workflow, check or gate in answer to a failure.

## Releases

- A change that deprecates something says so in its commit body as `Deprecated: <what>, use <instead>`, and a breaking
  change marks its title with `!`, so the release notes and `x-app-upgrade` tell every app what to change.
- A change does not touch a version. Versions are raised only by a release, and a release is cut only when the owner
  asks for one: `scripts/cut_release.sh` raises them, and that one commit is pushed to `main`,
  titled `chore(release): <version>`. Publishing follows from that commit alone, and every app's lock update
  too when `flake.nix` or `nix/` changed since the release before.
- X-App is at 0.x. Until 1.0, a release that holds a breaking change (a commit whose title carries `!`) is a new minor
  version (0.221.x to 0.222.0), and every other release a patch (0.221.2 to 0.221.3). So a new minor version always
  means an app has something to change, and a patch never does.
- The agent package, `packages/agent`, has its own version, raised by the same rule and only in a release that holds
  a change to the agent package itself. X-App's exact dependency on it is raised in the same commit.
