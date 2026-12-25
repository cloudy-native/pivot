# Import and export

Bring work in from Jira, GitHub or Linear, and take all of it out again whenever you like.

## Import from Jira

Stephen only reads from Jira. Connect with a site, email and API token, choose projects, run the preview (it writes
nothing), then import. Epics become projects; stories with children become tracks. Importing again updates what earlier
imports brought in, or starts fresh if you ask. Tasks keep their Jira keys unless you tick *Give tasks their project's
key*; the old key still finds the task.

## Import from GitHub or Linear

**Import → GitHub** turns a repository's issues into tasks in a project of their own; **Import → Linear** does it for a team. Title,
text, labels, state and Linear's priority come along, and each task links back. Tick *Closed issues too* for the finished ones.
Import again to add new issues: tasks you already have stay as you left them.

<img src="images/import.webp" alt="The GitHub import with a repository filled in">

Issues opened by people outside the GitHub repository land in **Later**, so no agent works on a stranger's words before you've read
them. Stephen only reads from GitHub and Linear, and doesn't store the token.

## Take your data with you

**Export** is in a project's **Project** tab, and in **Settings** for everything. JSON holds it all: projects, tasks, notes,
links, places, artifacts, sessions and history. CSV gives you the tasks, or the history, for a spreadsheet. The file is made in
your browser. Agent tokens and Jira credentials are never in it.
