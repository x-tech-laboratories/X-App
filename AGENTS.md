# Instructions for AI agents

## X-Tech standards

- Follow the [Application Standard](https://x-tech-laboratories.github.io/standards/application/) and the
  [Design Guidelines](https://x-tech-laboratories.github.io/standards/design/), whose source is `src/content/docs/standards/`
  in [x-tech-laboratories.github.io](https://github.com/x-tech-laboratories/x-tech-laboratories.github.io). Ask before
  changing either, since a change applies to every X-app.
- **Look in X-App before building anything.** Before adding a feature, widget, helper or style, search X-App itself for it: the
  module table in its [README](https://github.com/x-tech-laboratories/X-App#readme), its
  [guides](https://github.com/x-tech-laboratories/X-App/tree/main/docs/guides), its source, by what the thing does and
  not only by name, [its decisions](https://github.com/x-tech-laboratories/X-App/blob/main/docs/decisions.md), its open and closed
  issues, its merged pull requests and its unmerged branches. Do the same in
  [Halon](https://github.com/x-tech-laboratories/Halon) for styling. Search `origin/main` after a `git fetch`, since a local
  checkout may be weeks behind.
  Use what is there; where it falls short, extend it, and move what overlaps onto one version.
- **Say which kind of missing it is.** Report a gap as one of: not in X-App; in X-App but not connected to the app; or
  connected but broken. Name the file or pull request that shows it. "Missing" alone hides what is already built.
- **A follow-up is an issue.** Work a pull request leaves for later is filed as an issue before it merges, and the pull
  request links it; a line in its description is lost once it lands.
- **An app's code is only its own subject.** Anything another app could use belongs here, or in Halon for styling, with
  tests, a README row and its guide.

## CI

- Each change is checked once, in the merge queue, not on its pull request. Set auto-merge when opening one
  (`gh pr merge <number> --squash --auto`), then follow it until it lands. A failed check drops it from the queue and clears
  auto-merge: push the fix and set auto-merge again.
- CodeQL's default setup stays off in every repository: a pull request it analyses can stay outside the queue. The weekly
  `code-analysis.yml` runs those queries instead.
- A job runs only when what it checks has changed, as [What runs when](docs/guides/checks-and-releases.md#what-runs-when)
  lists; a new job or workflow says what starts it there. A job the ruleset requires is skipped by an `if`, never by
  `on.paths`, and one the ruleset does not require holds nothing back unless a required job fails with it.
- Push a finished change once, with fixes for all its failed checks in one more push, since every push takes runners from
  the other repositories.

## Releases

- A change that deprecates something says so in its commit body as `Deprecated: <what>, use <instead>`, and a breaking
  change marks its title with `!`, so the release notes and `x-app-upgrade` tell every app what to change.
- A pull request does not touch a version. Versions are raised only by a release, cut when a feature is complete or
  a fix must reach the apps: `scripts/cut_release.sh` raises them, and that one commit goes in as its own pull request,
  titled `chore(release): <version>`. Publishing follows from that pull request alone, and every app's lock update
  too when `flake.nix` or `nix/` changed since the release before.
- X-App is at 0.x. Until 1.0, a release that holds a breaking change (a commit whose title carries `!`) is a new minor
  version (0.221.x to 0.222.0), and every other release a patch (0.221.2 to 0.221.3). So a new minor version always
  means an app has something to change, and a patch never does.
- The agent package, `packages/agent`, has its own version, raised by the same rule and only in a release that holds
  a change to the agent package itself. X-App's exact dependency on it is raised in the same commit.
