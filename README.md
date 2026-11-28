# F.R.O.N.T.I.E.R — Student Critics' Forum

A responsive student discussion platform with a public editorial homepage, acronym manifesto, daily polls, Forum of the Week, debate submissions, board directory, statement archive, membership applications, member sign-in, and a private administrator dashboard.

## Important: real cross-device operation

The project uses a PostgreSQL database. It is **not** a browser-only demo: applications, approvals, memberships, votes, debates and published content are stored server-side and are shared across devices once deployed with a database.

## Deploy on Render + PostgreSQL

1. Create a free PostgreSQL database with a provider such as Render or Neon. Copy its connection string (`DATABASE_URL`).
2. Upload the contents of this ZIP to a new GitHub repository (the files should be in the repository root).
3. In Render, choose **New → Blueprint**, connect that repository, and apply `render.yaml`.
4. In the service's Environment settings, set `DATABASE_URL` to the PostgreSQL connection string. Render generates `ADMIN_KEY` and `JWT_SECRET` from the blueprint. Keep both secret.
5. Deploy. Open the generated `https://...onrender.com` address.
6. To open the administrator dashboard, choose **Administration** in the footer and enter the service's `ADMIN_KEY` value from Render's Environment page.

The server automatically creates the database tables and starter poll, board entry and archive statement on first launch.

## Features

- Applications from any device are saved to PostgreSQL.
- The administrator reviews, approves, rejects or suspends applicants.
- Approved members sign in and receive their membership ID.
- Only approved members can vote or submit contributions.
- A member can vote once per poll.
- New polls, statements and board entries can be published from the admin dashboard.
- Debates and forum proposals are queued for review; publish/reject workflow endpoints are included.
- Responsive layout, scroll reveals, animated ticker, cursor glow, and springy magnetic hover buttons.

## Security and moderation notes

- Change/rotate the generated `ADMIN_KEY` if it is ever exposed. Never publish it or commit it to GitHub.
- Use a unique strong password for each account. The app stores password hashes, not plaintext passwords.
- The age-range field is only for broad community context; do not collect addresses, school names, phone numbers or other unnecessary personal data.
- This starter has no email-notification provider configured. Applications are visible in the administrator dashboard; connect a mail service separately if email alerts are desired.
- Review submissions before publishing. The database stores submissions as `pending` until reviewed.
- For a real public launch, configure backups, rate limiting, a privacy notice, terms, and an age-appropriate moderation process.

## Local preview

Requires Node.js 20+ and PostgreSQL. Set `DATABASE_URL`, `ADMIN_KEY`, and `JWT_SECRET`, then run:

```bash
npm install
npm start
```

Open `http://localhost:3000`.
