# TimeTable

A personal timetable, attendance, and study tracker built with plain HTML, CSS, and JavaScript. No build step or backend is required — all data is stored locally in your browser.

## Features

- **Local Accounts** — Sign up and log in with per-user data isolated in `localStorage` (passwords hashed with SHA-256 via the Web Crypto API).
- **Dashboard** — Overview widgets for overall attendance %, study streak, today's class count, and XP/level, plus today's schedule, daily goal progress, daily quote, live clock, and a weekly attendance trend chart.
- **Calendar** — Monthly calendar showing attendance status indicators; click any day to mark classes as present (`P`), absent (`A`), or unmarked (`—`).
- **Weekly Timetable** — Manage classes by day of the week with start/end times, room/notes, drag-and-drop reordering, and optional 10-minute pre-class reminders.
- **Attendance & Predictor** — Per-subject attendance progress bars, a target % calculator (how many classes you can skip or need to attend), and a subject distribution chart.
- **Subjects** — Create, edit, and delete color-coded subjects used across the timetable, attendance tracker, and notes.
- **Pomodoro Timer** — 25-minute focus / 5-minute break timer with an animated SVG progress ring, daily completed session counter, audio chime, and optional desktop notifications.
- **Notes** — Notes linked to subjects with subtle color accents, comma-separated tags, and live search.
- **Daily Goals** — Simple checklist integrated with the dashboard progress bar and XP system.
- **Stats** — Interactive bar and line charts for attendance by subject and the last 7 days.
- **Exam Countdown** — Track upcoming exams sorted by date with remaining days highlighted by urgency.
- **Settings** — Enable desktop notifications, export/import data as JSON, or reset all user data.
- **Design** — Minimalist Black Grid UI using a Black (`#080808`), Dark Graphite (`#181818`), and Golden Yellow (`#EAC54F`) palette with Font Awesome icons.

## Project Structure

```text
timetable-project/
├── index.html   # App layout, navigation tabs, and modal dialogs
├── style.css    # Black & Gold Grid design tokens, layout, components, and responsive rules
├── script.js    # Client-side state, storage, rendering, charts, and event handling
└── README.md    # Project documentation
```

## Getting Started

1. Clone or download this repository.
2. Open `index.html` directly in a modern browser.

Optionally, run a local static server from the project directory:

```bash
python3 -m http.server 8000
```

Then visit `http://localhost:8000`.

> **Note:** `crypto.subtle` (used for password hashing) requires a secure context (`https://`, `http://localhost`, or most modern browsers' `file://` handling). Using `http://localhost` ensures notifications and Web Crypto work consistently.

## Dependencies

Loaded via CDN in `index.html` (internet connection required for icons, fonts, and charts):

- [Chart.js](https://www.chartjs.org/) — Attendance charts
- [Font Awesome 7.0.1](https://fontawesome.com/) — Sidebar icons
- [Google Fonts — Outfit](https://fonts.google.com/specimen/Outfit) — Typography

## Data Storage & Privacy

All data stays in your browser:

- `sv_users` (`localStorage`) — Registered local usernames and password hashes
- `sv_data_<user>` (`localStorage`) — Subjects, schedule, attendance, notes, goals, exams, streak, XP, and Pomodoro count
- `sv_cur` (`sessionStorage`) — Currently signed-in user for the active tab session

This app is designed for personal client-side use only; use **Export / Import** to back up or move your data between browsers.

## Credits

Built at Bosscoder School of Technology.
