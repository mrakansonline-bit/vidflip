# Putting VidFlip online (free)

VidFlip is a plain website (this repo) plus a free database (Supabase) that stores classes, posts, stickers and watch tracking.

**Live site (GitHub Pages):** https://mrakansonline-bit.github.io/vidflip/ . It updates by itself whenever `main` changes. It moved here from Vercel because school web filters were blocking `vercel.app` addresses; section 2 below is kept only for reference.

## 1. Create the database (Supabase)

1. Go to <https://supabase.com> and click **Start your project**. Sign in with GitHub.
2. Click **New project**. Name it `vidflip`, make up a database password (save it somewhere), pick the region closest to you, and click **Create new project**. Wait a minute or two while it sets up.
3. In the left sidebar open **SQL Editor**, click **New query**, paste in everything from [`supabase/schema.sql`](supabase/schema.sql), and click **Run**. You should see "Success. No rows returned".
4. Open **Authentication > Sign In / Providers** (sometimes just called **Providers**):
   - Turn on **Allow anonymous sign-ins** and save. Students join with a class code instead of an account, and this is what makes that work.
   - Leave **Email** turned on. That's how you sign in as the teacher.
5. Open **Authentication > Rate Limits** and raise **Anonymous sign-ins** from 30 to **300** per hour, then save. Otherwise a whole class joining from one school network can hit the limit.
6. Open **Project Settings > API Keys** (or **Data API**). Copy the **Project URL** and the **anon public** key (newer projects call it the **publishable** key, starting `sb_publishable_`).
   - These two values are safe to share: the database rules are what keep classes private.
   - Never share the **service_role** or **secret** key.
7. Put them into [`config.js`](config.js) in this repo (on GitHub, open the file, click the pencil icon, paste them between the quotes, and click **Commit changes**), or send them to Claude to do it.

## 2. Put the site online (Vercel, not used: blocked on school networks)

The live site uses GitHub Pages instead (repo Settings > Pages > Deploy from branch `main`, folder `/`).

1. Go to <https://vercel.com/signup> and choose **Continue with GitHub**. Pick the free **Hobby** plan.
2. Click **Add New > Project**, find `vidflip` and click **Import**. If it's not listed, click **Adjust GitHub App Permissions** and give Vercel access to the `vidflip` repo.
3. Leave the settings as they are (Framework Preset: **Other**, no build command) and click **Deploy**.
4. When it finishes you get an address like `https://vidflip-abc123.vercel.app`. **That's the link you share with students.** Every time this repo changes on GitHub, Vercel updates the site by itself.

## 3. Point the database at your site

In Supabase open **Authentication > URL Configuration**, set **Site URL** to your site's address (currently `https://mrakansonline-bit.github.io/vidflip/`), and save. This makes the "confirm your email" link take you back to VidFlip.

## 4. First sign-in

1. Open the site link, go to **I'm the teacher**, enter your email and a password, and click **Create teacher account**.
2. Click the link in the confirmation email, then sign in.
   - The **first** account to sign in becomes the teacher. Anyone who signs up later can't create classes or see yours.
3. Create a class. You get a code made of a classroom word and a number, like `Apple3`. Students can type it in any capitalization.
4. Add a topic, then give students the link and the code.

## How it works for students

- Students open the link, tap **I'm a student**, and enter the code and their name. No account or email needed.
- They should use the same device and browser each time, because that's how VidFlip remembers who they are. If they switch devices, they just join again with the code (their old videos stay with their old browser).
- The main way to post is a **Canva link** (Share > Anyone with the link > Can view > Copy link). Uploading an MP4 or MOV is offered only as a fallback, capped at 25 MB.
- They see classmates' videos only after you click **Open for sharing** on that topic **and** they've posted their own. The database enforces this, not just the page.
- They can leave a sharing preference, but they can't opt out. Every video is on the class wall unless you click **Keep off class wall** on it.

## Free plan limits to know about

- **Supabase free:** 500 MB database (plenty), 1 GB of file storage (about 40 to 80 uploaded clips at 25 MB; Canva links use almost nothing), 5 GB of downloads a month, and 2 projects.
- **Paused after a week of no use:** free Supabase projects pause after 7 days with no activity, for example over a school break. If the site says it can't reach the class, sign in to supabase.com and click **Restore project**. It takes a minute or two.
- **GitHub Pages:** free for public repos, about 100 GB of downloads a month (the videos themselves are served by Canva or Supabase, not Pages).

## Watch tracking

The teacher view shows, for each video, who watched it, how long, where they stopped (paused, scrolled away, left the page, or finished) and any skips.

- **Uploaded files** are tracked to the second.
- **Canva videos** play inside Canva's own player, which doesn't tell other websites when someone presses play, pauses or skips. For those VidFlip records how long the player was open on screen and when the student scrolled away. If a student taps **Open** to watch in Canva itself, VidFlip only knows that they opened it.
- Students see a note on the class wall saying that their teacher can see how long videos were watched.
