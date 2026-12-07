# VidFlip

A Flipgrid-style class video board. Students join with a class code, post a Canva video link (or upload a short MP4/MOV as a last resort), and see classmates' videos only after the teacher opens sharing and they've posted their own. Includes a mobile swipe feed, positive emoji stickers, a teacher review view with private notes, watch tracking, and per-video "keep off the class wall" control.

- Plain HTML, CSS and JavaScript, with no build step. Hosted on Vercel.
- Data, sign-in and video files live in Supabase. All privacy rules are enforced by the database (`supabase/schema.sql`).

**To set it up, follow [SETUP.md](SETUP.md).**

## Files

| File | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The site |
| `config.js` | Your Supabase URL and public key |
| `supabase/schema.sql` | Database tables and privacy rules. Run it once in the Supabase SQL Editor (it's safe to run again after updates). |
