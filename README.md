# MoneyBook

A simple income and expense tracker that works offline and installs on iPhone, Android, Windows and Linux.

Open the app at **https://ngaboja81-oss.github.io/moneybook/**

## Languages

The app is in English, Russian, Kinyarwanda and French. Pick the language at the top of the screen; the choice is
remembered on that device. On the first visit the app follows the phone's or computer's language.
All text lives in `i18n.js`: to add a language, copy the `en` block, translate it and add it to
the picker in `index.html`. Categories are always saved in English, so records look the same on
every device whatever language it uses.

## Accounts

Each person creates an account with their email and a password
(at least 8 characters, with a lowercase letter, a capital letter and a number).
Signing up is instant: there is no confirmation email ("Confirm email" is switched off in Supabase).
When someone forgets their password, a 6-digit code is emailed to them to set a new one, so the
real owner of an address can always take back an account someone else opened with it.
Records sync between all devices signed in to the same account and are also kept on the device,
so the app works offline.

## How it is protected

The server is [Supabase](https://supabase.com) (project `kbtbisatrsjqkjqccezp`). `supabase/schema.sql` sets it up.

* Row level security is on for every table, and the browser cannot touch any table directly.
  The app can only call four database functions, which take the user from their login token,
  check every value and enforce rate limits.
* The only key in the app is Supabase's *publishable* key, which is meant to be public.
  The secret key stays in Supabase.
* Amounts, categories and currencies are checked on the server; nothing the browser sends is trusted.
* There are no roles or admin flags; a user can never choose one.
* Rate limits: sign-ups, sign-ins and code checks are limited per internet address by Supabase;
  each user may read 60 times at once (then 1 per second) and change 2,000 records at once (then 20 per second).

## Tests

* `supabase/security-test.sql`: paste into the Supabase SQL editor. Runs 16 checks with two pretend users
  and undoes everything at the end.
* `tests/load-test.mjs`: `node tests/load-test.mjs 100` signs up 100 people in the same second, then has everyone
  save and read records at once and checks nobody sees anyone else's data. Delete the test accounts afterwards
  (the command is at the top of the file).

## Alerts

`.github/workflows/health.yml` checks the app, the sign-in service and the database every 5 minutes,
and also whether users' apps reported errors. If anything is wrong it opens an issue labelled **alert**
(GitHub emails you) and closes it when things are back to normal.
