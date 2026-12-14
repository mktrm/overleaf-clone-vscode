# Overleaf Clone

Copy an Overleaf project link, then run **Overleaf: Clone Project from Link** from the Command Palette.

The project is cloned into `~/Documents/repos` (setting `overleafClone.reposDir`), named after the Overleaf project (read from the browser tab that has it open; if none, guessed
from `\title{}` and you confirm), opened in a window, and Claude Code is opened there. A project
that is already cloned is pulled and opened instead of cloned again.

Git authentication uses whatever credential helper git already has for `git.overleaf.com`.

Rebuild and install after editing: `python3 build.py && code --install-extension overleaf-clone-*.vsix --force`
