# Shea Movie Night

The Shea family's movie night app: find movies by mood, genre, studio or person; keep shared lists per person you watch with ("With Ellen", "With Francis") with their own suggestions; follow directors, actors and studios; mark what you've seen; rate and review.

- **App:** plain HTML/CSS/JS at the repo root, served by GitHub Pages. Add it to your phone's home screen.
- **Server:** one Supabase Edge Function, `supabase/functions/movie-night`, in the family Supabase project. It holds the TMDB key (secret `TMDB_TOKEN`), checks 4-digit PIN sign-ins, and reads/writes the `mn_*` tables.
- **Movie data:** TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.

## Status
- Phase 1 (built): sign-in, Find, movie details + trailers, shared lists with per-list suggestions, favorites (directors, actors, studios), studio pages, seen-it, ratings and reviews.
- Phase 2 (next): family weekend rotation, availability, host posting, voting, attendance, admin, reminders.
- Phase 3: groups, one-off side nights, theater trips.

Spec and decisions: `claude/movie-night-app.md` in the Life Organizer project.
