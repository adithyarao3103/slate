<div align="center">

<img src="icons/pentagon.svg" width="88" alt="">

# Slate

**One page that answers "what should I work on now?"**

Projects, to-dos and papers to read, for people with too many things going at once.<br>
No server, no account, no tracking. Your data stays in a private repo that you own.

<br>

<img src="docs/home.webp" width="860" alt="Slate on the home page: the steps that fit in two hours, with to-dos and repeating reminders beside them">

</div>

<br>

## Why

With many projects running, the hard part is picking one up again after three weeks away. So every project in Slate has one **next step**, small enough to start right away. Say how much time you have, and Slate lists the steps that fit.

## What it does

- **Next steps first.** Choose 30 minutes, 2 hours or a full day, and see every step that fits. Tick one off and the project's following step takes its place.
- **To-dos with a priority, a deadline and a time.** Star a to-do inside any project and it shows on Home, and so does anything due within three days.
- **Week.** Drag projects onto the days you want to work on them, and Home shows each one only then.
- **A drawing for every day.** Each date has its own, and everything you finish inks in a piece of it in the color of its project.
- **What I did.** Finished steps and to-dos, week by week, ready to copy into a report.
- **A Home you can trim.** Fold any part of it, or hide it in Settings.
- **Links** in any step or to-do. Paste an address, write `[a name](https://…)`, or use Add a link in its menu.
- **Repeating reminders**, such as a weekly group meeting or a monthly backup. Tick one and it comes back on its next date. Add it to your calendar to get a real alert.
- **Projects** with to-dos, calculations and results. Add your own lists, drag to reorder, and turn any to-do into the next step.
- **LaTeX everywhere.** Write `$E = mc^2$` in a title, a note or a result.
- **Covers.** Every project gets a pattern grown from its own name. Pick a variation, give it any color, or use your own photo. The page colors then follow the photo.
- **Papers to read.** Paste an arXiv number and the title, authors, abstract and link are filled in for you. On Android, share a paper straight to Slate.
- **Your own sections**, such as a journal club or a talk, each entry with a date and a checklist.
- **Works offline** on laptop, tablet and phone, and syncs when you are back online.
- **Gone quiet.** Projects untouched for three weeks are listed, so you can continue them or set them aside.

<div align="center">
<br>
<img src="docs/project.webp" width="860" alt="A project page with its next step, to-dos, calculations and results">
</div>

## Eight styles

Each style changes the shapes, fonts and layout, not only the colors. Combine any of them with 14 color sets, or add your own CSS in Settings. Every device keeps its own look.

| | |
|:---:|:---:|
| <img src="docs/style-glass.webp" alt="Glass style"><br>**Glass** | <img src="docs/style-material.webp" alt="Material style"><br>**Material** |
| <img src="docs/style-compact.webp" alt="Compact style"><br>**Compact** | <img src="docs/style-print.webp" alt="Print style"><br>**Print** |
| <img src="docs/style-terminal.webp" alt="Terminal style"><br>**Terminal** | <img src="docs/style-poster.webp" alt="Poster style"><br>**Poster** |
| <img src="docs/style-swiss.webp" alt="Swiss style"><br>**Swiss** | <img src="docs/style-eink.webp" alt="E-ink style"><br>**E-ink** |

## Set up your own

You need a free GitHub account and about ten minutes.

**1. Put the app online.** Copy this repo to your account. Then open **Settings → Pages**, choose the `main` branch and `/ (root)`, and save. Your app appears at `https://YOUR-USERNAME.github.io/REPO-NAME/`.

**2. Make a home for your data.** Create a second repo, for example `slate-data`. Make it **private** and tick *Add a README*.

**3. Create an access token.** On [GitHub's token page](https://github.com/settings/personal-access-tokens/new), give it access to **only** `slate-data`, and set **Contents** to *Read and write*.

**4. Connect.** In Slate, click **Set up sync**, then enter `YOUR-USERNAME/slate-data` and the token. Repeat this step on each device.

To install it as an app, use *Install* in Chrome or Edge, or *Add to Home Screen* on a phone or tablet.

> [!IMPORTANT]
> Never put your token or your data in the public repo. Slate refuses to connect to a data repo that is public.

## How syncing works

```mermaid
flowchart LR
    A[Laptop] <--> G[(data.json in your<br>private repo)]
    B[Tablet] <--> G
    C[Phone] <--> G
```

Every change is saved on the device first, then sent to `data.json` through GitHub's API. If two devices change different things, both changes are kept. If they change the same field, the newer edit wins. Each save is a commit, so you can always go back to an earlier version.

The token is stored only in your browser, and the page is allowed to connect only to itself, to `api.github.com`, and to `inspirehep.net` and `api.datacite.org` for paper details. Those two receive only the arXiv number.

## Shortcuts

| Key | What it does |
|---|---|
| <kbd>Ctrl</kbd> <kbd>K</kbd> or <kbd>⌘</kbd> <kbd>K</kbd> | Search everything, or add something |
| <kbd>/</kbd> | The same |
| <kbd>Enter</kbd> | Add the line, or finish editing a title or next step |
| <kbd>Ctrl</kbd> <kbd>Enter</kbd> | Finish editing a note or to-do, where <kbd>Enter</kbd> starts a new line |
| <kbd>Esc</kbd> | Cancel the edit |
| <kbd>↑</kbd> <kbd>↓</kbd> on a line's handle | Move it up or down |

## Change it

Plain HTML, CSS and JavaScript, with nothing to build. Edit a file and reload.

```
index.html      the page
app.js          everything it does
app.css         layout, colors and the Glass style
styles/         one stylesheet for each other style
icons/          app icons
vendor/         KaTeX and the fonts
sw.js           keeps a copy so it opens offline
```

To change a single style, start your CSS rule with its name:

```css
[data-style="material"] .cover { border-radius: 50%; }
```

If your own CSS ever breaks the page, open it with `?safe#settings` at the end of the address. Your CSS is then switched off so you can fix it.

## Thanks

Math is drawn by [KaTeX](https://katex.org). The fonts are Geist, Roboto Flex, STIX Two, JetBrains Mono, Archivo, Inter Tight and Literata. The first design was inspired by [ytm-rs](https://github.com/grapedjuice/ytm-rs).

<div align="center">
<br>
<sub>The project covers are drawn in code. The letters of a name choose one of 18 kinds of drawing and every number in it. Point at one and it moves in its own way: the doughnut rolls, the waves ripple, the nerve cell fires.</sub>
</div>
