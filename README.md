# Code Tour 2 🗺️

Code Tour 2 is a Visual Studio Code extension for recording and playing back guided walkthroughs of your codebase. A tour is a series of steps, each tied to a directory, a file, or a line, with a description of that code. Steps support full markdown and embedded YouTube videos, and tours play back in the **Code Tour 2** panel so you can follow along while you read and edit code.

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/play-tour.gif" alt="Stepping through a tour in the Code Tour 2 panel while the editor follows along" />

Code Tour 2 is an independent fork of Microsoft's open source [CodeTour](https://github.com/microsoft/codetour) extension. It isn't affiliated with or endorsed by Microsoft. Existing `.tour` files work without changes.

Tours can be checked into a repo to share with your team, or [exported](#exporting-tours) to a tour file that anyone can replay without cloning the code. They're useful for onboarding to a new project or feature area, walking through a bug report, or explaining a code review.

This repository includes two sample tours in `.tours/`: `simple.tour` and `intro.tour`.

## Getting Started

Install the [Code Tour 2 extension](https://marketplace.visualstudio.com/items?itemName=mehulgawde.code-tour-2), then follow one of these guides:

- [Recording Tours](#recording-tours)
- [Exporting Tours](#exporting-tours)
- [Starting Tours](#starting-tours)
- [Navigating Tours](#navigating-tours)
- [Maintaining Tours](#maintaining-tours)
- [Reference](#reference)

## Recording Tours

To record a tour, click the `+` button in the **Code Tour 2** panel, or run the `CodeTour: Record Tour` command. Open files, click the `+` on the comment bar for the line you want to annotate, and write the step description in the panel. Add as many steps as you want, then click the stop button (the red square) when you are done. You can also create [directory steps](#directory-steps), [selection steps](#text-selection), or [content steps](#content-steps).

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/record-tour.gif" alt="Recording a new tour and adding two steps from the editor" />

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/create-tour-with-chat.gif" alt="Asking Claude in chat to write a tour; the new tour appears in the panel and plays" />

While you record, the panel looks the same as it does during playback, except that the current step's description is an editor. Click `Save Step` (or press `Cmd+S` / `Ctrl+S`) to save it, or `Cancel` to discard your changes. Moving to another step saves it automatically. When you are done, click `Finish Editing` on the last step, or the preview button in the panel title bar.

To move, rename, or delete the current step, click the `...` menu below its description.

The **Tours** tree is an alternative view of the tours, which supports acting on several steps at once. It is hidden by default. To show it while recording, right-click the panel's title and select `Tours`.

### Workspaces

If you record a tour in a multi-root workspace, you'll be asked which folder should store the tour. Tours are written as [files](#tour-files) in the workspace. Steps can still point at files in any folder in the workspace.

### Step Titles

To give a step a friendlier name:

1. While recording, click the `...` menu below the step description and select `Change Title`
2. Add a markdown heading at the top of the step description (`#`, `##`, and so on). A step that starts with `### Activation` uses that heading as its title.

### Text Selection

By default, a step is tied to the line you clicked `+` on. To call out a span of code, highlight it before you add the step. The selection is saved with the step.

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/selection-step.gif" alt="Selecting a block of code and adding it as a tour step" />

To change a selection later, edit the step, reset the selection, and save. You can also highlight code, right-click the editor, and select `Add CodeTour Step`.

### Re-arranging steps

New steps are appended to the end of the tour. To move a step:

- While recording, click the `...` menu below the step description and select `Move Up` or `Move Down`
- Hover over the step in the **Tours** tree and click the up or down arrow

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/edit-steps.gif" alt="Moving a step up and renaming it from the step menu" />

To insert a step in the middle of a tour, go to the step you want to follow, then create the new step.

### Deleting steps

Delete a step by:

- Right-clicking it in the **Tours** tree and selecting `Delete Step`
- Opening the step, clicking `...` below the description while recording, and selecting `Delete Step`

The **Tours** tree supports multi-select. `Cmd+click` (macOS) or `Ctrl+click` (Windows/Linux) several steps, then right-click and select `Delete Step`.

### Editing a tour

Right-click a tour in the **Tours** tree and select `Edit Tour`, or run `CodeTour: Edit Tour` while a tour is open. You can also open the `...` menu on a tour in the **Code Tour 2** panel and choose `Edit Tour`.

Right-click a tour in the **Tours** tree to change its title, description, or git ref (`Change Title`, `Change Description`, `Change Git Ref`), or to delete it (`Delete Tour`). The same actions are available from the tour's `...` menu in the panel.

### Linking Tours

To create a series of tours that play in order, prefix each title with its number, for example `1: Foo` and `2 - Bar`. The player then:

1. Shows a `Next Tour` control on the last step when a later tour exists
2. Shows a `Previous Tour` control on the first step when an earlier tour exists

You can also open a `*.tour` file and set `nextTour` to the title of the tour that should follow.

### Primary Tours

A codebase can have a primary tour for people opening the project for the first time. Right-click the tour in the **Tours** tree and select `Make Primary`. Marking a tour as primary clears that flag on any other tour. To undo it, select `Unmake Primary`.

A tour whose title starts with `#1 - ` or `1 - ` is treated as the primary tour automatically.

### Conditional Tours

Add a `when` property to a `*.tour` file to hide a tour unless a condition is true. The value is an expression evaluated with these variables:

- `isLinux` — the current user is on Linux
- `isMac` — the current user is on macOS
- `isWindows` — the current user is on Windows
- `isWeb` — the extension is running in the browser

Set `when` to `"isLinux"` to show a tour only for Linux users. Tours without `when` are always shown.

### Tour Markdown

Step descriptions support markdown: images, links, headings, and code fences. Code Tour 2 also understands the features below.

#### File References

Link a workspace file with a relative path, for example `[Open file](./file.html)`. Clicking the link opens that file.

Local images work the same way: `![Image](./icon.png)` renders `icon.png` in the step.

#### Step References

Link to another step in the current tour with a 1-based number: `[#2]` or `[#23]`. The link text defaults to `#<stepNumber>`. Customize it with a title, for example `[title][#2]`.

#### Tour References

Link to another tour by title, for example `[Tree View]`. That starts the tour at step 1. Append a step number to jump in: `[Tree View#3]`. Customize the link text with `[title][Tree View]`.

#### YouTube Videos

Put a YouTube URL on its own line to embed the video in the panel. Watch, share, embed, Shorts, and live URLs all work, including `youtu.be` links. You can also use a markdown link whose destination is a YouTube URL.

```markdown
https://www.youtube.com/watch?v=dQw4w9WgXcQ
```

#### Callouts

Start a block quote with a callout marker to render a titled note:

```markdown
> [!NOTE] Heads up
> This step depends on the local database.
```

Supported kinds include `NOTE`, `TIP`, `WARNING`, and `SUCCESS`.

#### Code Blocks

A fenced code block in a step shows **Copy** and **Insert**. **Insert** writes the snippet into the current file at the line the step is attached to, which is useful for interactive tutorials.

The snippet is formatted after insert, so you do not need to pad it with extra whitespace.

#### Shell Commands

A line that starts with `>>` and a command, for example `>> npm run compile`, renders as a shell block with a **Run** button. Clicking **Run** opens an integrated terminal named `CodeTour` and runs the command.

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/step-markdown.gif" alt="Writing a step with a tip and a shell command, then running the command" />

#### Command Links

Markdown links that use the `command:` scheme run a VS Code command. You can call built-in commands such as `vscode.open`, or commands from this extension such as `codetour.startTour`. Optional arguments go in a query string.

```markdown
<!-- Call a command that doesn't require arguments-->

[Start tour](command:codetour.startTour)

<!-- Call a command that requires arguments-->

[Open URL](command:vscode.open?["https://github.com/itsmehul/codetour"])
```

##### Well-Known Commands

These commands are commonly used in steps:

- `codetour.navigateToStep?stepNumber` — jump to a step in the current tour
- `vscode.open?["url"]` — open a URL in the default browser
- `workbench.action.tasks.build` — run the workspace build task
- `workbench.action.tasks.runTask?["taskName"]` — run a named workspace task
- `workbench.action.tasks.test` — run the workspace test task
- `codetour.sendTextToTerminal?["shellCommand"]` — run a shell command in the integrated terminal
- `codetour.startTourByTitle?["tourTitle"]` — start another tour by title

### Versioning Tours

When you record a tour, you'll be asked which git ref to associate with it.

- `None` — the tour follows whatever branch or commit is checked out, so the code can be edited during the tour
- `Current Branch` — the tour is tied to the current branch. If that branch is checked out, files stay editable. Otherwise the tour plays with read-only files
- `Current Commit` — the tour is tied to the current commit. If `HEAD` matches that commit, files stay editable. Otherwise the tour plays with read-only files
- Tags — the tour is tied to the selected tag

To change the ref later, right-click the tour in the **Tours** tree and select `Change Git Ref`.

### Content Steps

A content step has a title and markdown, and is not tied to a file or directory. Use it for an introduction or a transition. Create one by:

1. Clicking `Add Tour Step` in the panel. This button appears when the tour has no steps yet.
2. Clicking the `...` menu for a tour or step in the panel and selecting `Add Tour Step` while recording
3. Running the `CodeTour: Add Tour Step` command

You'll be asked for a title. The player then opens a virtual document so you can move between steps the same way as file steps.

### Directory Steps

While recording, right-click a directory in the **Explorer** and select `Add CodeTour Step`. Playback focuses that directory in **Explorer** and shows the description in a virtual Code Tour 2 document.

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/directory-step.gif" alt="Adding a folder as a tour step from the Explorer" />

### Tour Files

A recorded tour is written as JSON in the workspace `.tours` directory. You can edit the file by hand or create one from the [tour schema](#tour-schema). Tours are also discovered in `.vscode/tours`, `.github/tours`, and these well-known paths: `.tour`, `main.tour`, `.vscode/main.tour`.

Inside `.tours` or `.vscode/tours`, you can nest tour files in subdirectories.

#### Tour Schema

- `title` _(Required)_ — display name in the panel, tree, and quick pick
- `description` — optional tooltip text
- `ref` — optional git ref. See [versioning tours](#versioning-tours)
- `isPrimary` — marks the primary tour for the workspace
- `nextTour` — title of the tour that [follows this one](#linking-tours)
- `when` — condition that must be true before the tour is shown
- `steps` _(Required)_ — array of tour steps
  - `description` _(Required)_ — step text, plain or markdown
  - `file` — workspace-relative file path
  - `directory` — workspace-relative directory path. If both `directory` and `file` are set, `directory` wins
  - `uri` — absolute URI. Use `uri` or `file`, not both
  - `line` — 1-based line number
  - `pattern` — regular expression used when `line` is unset, so the step can follow matching line content
  - `title` — optional name shown for the step
  - `commands` — VS Code command strings to run when the step opens, for example `codetour.endTour` or `codetour.endTour?[2]`
  - `view` — VS Code view ID to focus when the step opens
  - `selection` — start and end positions for a highlighted span of code
  - `icon` — optional icon shown for the step
- `stepMarker` — optional marker string used to find step lines in source

For an example, see `.tours/simple.tour` in this repository.

## Exporting Tours

A recorded tour is written to the open workspace by default, which makes it easy to commit and share. For a private or one-off tour, click `Save tour as...` in the title dialog when you start recording. That writes the tour to a path you choose.

You can also record as usual, then open the tour's `...` menu in the panel (or right-click it in the **Tours** tree) and select `Export Tour`. Export embeds the contents of every file the tour needs, so someone can play it back without the original code. Delete the workspace tour file afterward if you do not want it in the repo.

## Starting Tours

Open a codebase that has one or more tours. The first time you open that workspace, a notification asks if you want to take a tour.

You can also start a tour by:

1. Opening the **Code Tour 2** panel and selecting a tour or a step
2. Running `CodeTour: Start Tour` and picking a tour

If the workspace has a single tour, `CodeTour: Start Tour` starts it immediately.

### Opening Tours

To play a tour file someone sent you, run `CodeTour: Open Tour File...`, or click the folder icon in the **Code Tour 2** panel title bar.

If a tour was [exported](#exporting-tours) and hosted at a public URL, run `CodeTour: Open Tour URL...`.

### Tour Markers

Lines that belong to a tour show a gutter icon. Hover the line and click `Start Tour` to open that tour at the matching step.

<img width="800" src="https://github.com/itsmehul/codetour/raw/HEAD/images/gifs/tour-markers.gif" alt="Starting a tour from a gutter marker, then hiding and showing the markers" />

To hide markers:

- Run `CodeTour: Hide Tour Markers`
- Click the eye icon in the **Code Tour 2** panel title bar
- Set `codetour.showMarkers` to `false`

## Navigating Tours

Once a tour starts, the **Code Tour 2** panel shows the tour list on the left and the current step on the right. Use **Previous** and **Next** to move through the tour, or click a step in the list. On the last step, **Finish Tour** ends the tour, or **Next Tour** starts the following tour when one is linked.

Keyboard shortcuts:

- `ctrl+right` / `cmd+right` — next step
- `ctrl+left` / `cmd+left` — previous step

The status bar shows the current tour and step. If you navigate away, resume with:

- The status bar item
- `CodeTour: Resume Tour`
- The current step in the panel

End a tour by:

- Clicking **Finish Tour** on the last step
- Clicking the stop button in the panel title bar
- Running `CodeTour: End Tour`

## Maintaining Tours

Tour files live in the repo, so review them in pull requests the same way you review other docs. When a step uses `line`, update the line number if the surrounding code moves. When a step uses `pattern`, the player finds the matching line even if it shifts.

## Reference

### Panel

The **Code Tour 2** panel appears when a workspace is open. During playback it lists tours and steps, and shows the current step's markdown, videos, and navigation. During recording it keeps the same layout, and lets you add, reorder, and edit steps.

The panel title bar includes record, open tour file, show/hide markers, edit, and end tour.

### Status Bar

While a tour is active, the status bar shows the tour title and step. Click it to jump back to the current file and line. The item hides when the tour ends.

### Contributed Commands

Commands appear in the palette under the `CodeTour` category:

- `CodeTour: Open Tour File...` — open an [exported](#exporting-tours) tour file
- `CodeTour: Open Tour URL...` — open a tour from a URL
- `CodeTour: Record Tour` — start the [tour recorder](#recording-tours)
- `CodeTour: Start Tour` — start a tour in the open workspace. Shown when the workspace has tours
- `CodeTour: Hide Tour Markers` — hide [tour markers](#tour-markers)
- `CodeTour: Show Tour Markers` — show [tour markers](#tour-markers)
- `CodeTour: Edit Tour` — edit the active tour
- `CodeTour: End Tour` — end the active tour
- `CodeTour: Resume Tour` — return to the current step
- `CodeTour: Add Tour Step` — add a [content step](#content-steps) while recording
- `CodeTour: Reset Progress` — clear saved tour progress

### Configuration Settings

- `Codetour > Prompt For Workspace Tours` — show a notification the first time a workspace with tours is opened
- `Codetour > Record Mode` — associate new steps by `lineNumber` or `pattern`. Defaults to `lineNumber`
- `Codetour > Show Markers` — show [tour markers](#tour-markers). Defaults to `true`
- `Codetour > Custom Tour Directory` — extra directory to scan for tours, for example `docs/tours`

### Keybindings

These shortcuts are active while a tour is open:

| Windows/Linux         | macOS               | Description                           |
| --------------------- | ------------------- | ------------------------------------- |
| `ctrl+right`          | `cmd+right`         | Move to the next step in the tour     |
| `ctrl+left`           | `cmd+left`          | Move to the previous step in the tour |
| `ctrl+down ctrl+down` | `cmd+down cmd+down` | End the current tour                  |
| `ctrl+up ctrl+up`     | `cmd+up cmd+up`     | Start a tour                          |

## Extension API

Other extensions can start and manage tours through this API:

- `startTour(tour: CodeTour, stepNumber: number, workspaceRoot: Uri, startInEditMode: boolean = false, canEditTour: boolean): void` — start a tour at a step, resolving relative paths from `workspaceRoot`. `startInEditMode` opens the recorder. `canEditTour` controls whether the tour can be edited.
- `startTourByUri(tourUri: vscode.Uri, stepNumber?: number = 0): void` — same as `startTour`, using a tour file URI
- `endCurrentTour(): void` — end the running tour, if any
- `exportTour(tour: CodeTour): Promise<string>` — export a tour with embedded file contents

Subscribe to tour events with:

- `onDidStartTour(([tour: CodeTour, stepNumber: number]) => void): Disposable` — fires when a tour starts or the step changes
- `onDidEndTour((tour: CodeTour) => void): Disposable` — fires when a tour ends

```javascript
const codeTourExtension = vscode.extensions.getExtension(
  "mehulgawde.code-tour-2"
);
if (codeTourExtension) {
  const codeTourApi = codeTourExtension.exports;

  codeTourApi.onDidStartTour(([tour, stepNumber]) => {
    console.log("Tour started: ", tour.title);
  });

  codeTourApi.onDidEndTour(tour => {
    console.log("Tour ended: ", tour.title);
  });
}
```
