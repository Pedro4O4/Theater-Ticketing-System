// Adds the theater team's past plays to the events collection and marks them as Tarallay history.
// Safe to run again: a play that already exists (same title, same day) is only marked, never duplicated.
//
//   node scripts/seed-tarallay-history.js --dry-run                 show what would change, write nothing
//   node scripts/seed-tarallay-history.js                           add the plays
//   node scripts/seed-tarallay-history.js --organizer team@mail.com the plays are owned by this user
//   node scripts/seed-tarallay-history.js --flag-title "صفر"        also mark every existing approved event with this title (diacritics ignored, a note in brackets is fine)
//
// Reads MONGODB_URI from ./.env like the tools in local-tools.
require('dotenv').config({ path: './.env' });
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const POSTER_DIR = path.join(__dirname, 'tarallay-history');
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // same limit the API enforces for event images

// Everything here is read from the four posters. The date is stored at midday UTC so it stays the same
// calendar day in Cairo. The posters give 6:00 pm for the first three plays and no time for the last one.
const PLAYS = [
  {
    file: 'efta-2025.jpg',
    title: 'إفثا',
    date: [2025, 4, 9],
    startTime: '18:00',
    location: 'مسرح كنيسة رئيس الملائكة ميخائيل بطوسون',
    description: 'عرض مسرحي من سلسلة «درب الصليب» (12)، قدّمه فريق تراللي المسرحي على مسرح كنيسة رئيس الملائكة ميخائيل بطوسون، الأربعاء 9 أبريل 2025 في تمام الساعة 6 م.',
  },
  {
    file: 'qasr-el-nile-2022.jpg',
    title: 'كوبري قصر النيل',
    date: [2022, 11, 4],
    startTime: '18:00',
    location: 'مسرح كنيسة الملاك ميخائيل بطوسون',
    description: 'حفل العيد التاسع والعشرين لاجتماع الشباب بكنيسة العذراء بروض الفرج، على مسرح كنيسة الملاك ميخائيل بطوسون، الجمعة 4 نوفمبر 2022 في تمام الساعة 6 م. تضمّن الحفل خورس راشي للألحان، وكورال لمسة حياة، وفريق تراللي المسرحي.',
  },
  {
    file: 'cake-in-a-mug-2024.jpg',
    title: 'كعكة في مج',
    date: [2024, 10, 31],
    startTime: '18:00',
    location: 'مسرح كنيسة الملاك بطوسون',
    description: 'عرض مسرحي ضمن اجتماع الشباب بكنيسة السيدة العذراء بروض الفرج، على مسرح كنيسة الملاك بطوسون، الخميس 31 أكتوبر 2024 الساعة 6:00.',
  },
  {
    file: 'the-last-painting-2024.jpg',
    title: 'اللوحة الأخيرة',
    date: [2024, 4, 18],
    startTime: undefined,
    location: 'مسرح كنيسة الملاك بطوسون',
    description: 'عرض مسرحي من سلسلة «درب الصليب» (11)، على مسرح كنيسة الملاك بطوسون، 18 أبريل 2024.',
  },
];

function parseArgs(argv) {
  const args = { dryRun: false, organizer: undefined, flagTitle: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--organizer') args.organizer = argv[++i];
    else if (argv[i] === '--flag-title') args.flagTitle = argv[++i];
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  if (argv.includes('--organizer') && !args.organizer) throw new Error('--organizer needs an email');
  if (argv.includes('--flag-title') && !args.flagTitle) throw new Error('--flag-title needs some text');
  return args;
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Drops Arabic diacritics and the tatweel stretch, and squeezes spaces, so "صِفر ( الخميس )" compares like "صفر ( الخميس )".
const normalizeTitle = (text) => text.normalize('NFKC').replace(/[\u0640\u064B-\u065F\u0670]/g, '').replace(/\s+/g, ' ').trim();

function readPoster(file) {
  const bytes = fs.readFileSync(path.join(POSTER_DIR, file));
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isJpeg) throw new Error(`${file} is not a JPEG`);
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${file} is larger than 3 MB`);
  return `data:image/jpeg;base64,${bytes.toString('base64')}`;
}

async function findOrganizer(users, email) {
  if (email) {
    const user = await users.findOne({ email: new RegExp(`^${escapeRegex(email)}$`, 'i') });
    if (!user) throw new Error(`No user with the email ${email}`);
    return user;
  }
  const owner = (await users.findOne({ role: 'System Admin' })) || (await users.findOne({ role: 'Organizer' }));
  if (!owner) throw new Error('There is no admin or organizer user to own the plays. Pass --organizer <email>.');
  return owner;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');

  // Read every poster before connecting, so a bad file stops the run early.
  const posters = new Map(PLAYS.map((play) => [play.file, readPoster(play.file)]));

  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const events = db.collection('events');
  const organizer = await findOrganizer(db.collection('users'), args.organizer);
  console.log(`${args.dryRun ? '[dry run] ' : ''}Owner of new plays: ${organizer.email || organizer.username || organizer._id}`);

  for (const play of PLAYS) {
    const [year, month, day] = play.date;
    const dayStart = new Date(Date.UTC(year, month - 1, day));
    const dayEnd = new Date(Date.UTC(year, month - 1, day + 1));
    const existing = await events.findOne({ title: play.title, date: { $gte: dayStart, $lt: dayEnd } });

    if (existing) {
      if (existing.tarallayHistory === true) {
        console.log(`= ${play.title}: already in the history`);
      } else {
        if (!args.dryRun) await events.updateOne({ _id: existing._id }, { $set: { tarallayHistory: true } });
        console.log(`~ ${play.title}: already exists, marked as Tarallay history`);
      }
      continue;
    }

    const now = new Date();
    const doc = {
      organizerId: organizer._id,
      title: play.title,
      description: play.description,
      date: new Date(Date.UTC(year, month - 1, day, 12)),
      location: play.location,
      category: 'theater',
      image: posters.get(play.file),
      ticketPrice: 0,
      totalTickets: 0,
      remainingTickets: 0,
      status: 'approved',
      reapprovalPending: false,
      tarallayHistory: true,
      theater: null,
      hasTheaterSeating: false,
      requiresOrganizerApproval: true,
      paymentDeadlineMinutes: 30,
      seatHoldDeadlineMinutes: 3,
      seatPricing: [],
      bookedSeats: [],
      seatConfig: [],
      otp: null,
      otpExpires: null,
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    if (play.startTime) doc.startTime = play.startTime;
    if (!args.dryRun) await events.insertOne(doc);
    console.log(`+ ${play.title}: ${args.dryRun ? 'would be added' : 'added'}`);
  }

  if (args.flagTitle) {
    // The title has to match as a whole, ignoring case, spaces and Arabic diacritics, and it may end with a note
    // in brackets. So "صفر" finds "صِفر ( الخميس )" and "صِفر ( الجمعة)", but not "من الصفر" or "صفر الى المئة".
    // Titles are compared here, not in the query, because Mongo cannot ignore diacritics. Only titles are loaded.
    const wanted = new RegExp(`^${escapeRegex(normalizeTitle(args.flagTitle))}(\\s*[(（].*[)）])?$`, 'i');
    const approved = await events
      .find({ status: 'approved' })
      .project({ title: 1, date: 1, tarallayHistory: 1 })
      .toArray();
    const matches = approved.filter((event) => typeof event.title === 'string' && wanted.test(normalizeTitle(event.title)));
    if (matches.length === 0) console.log(`? No approved event is titled "${args.flagTitle}"`);
    for (const match of matches) {
      const when = match.date ? match.date.toISOString().slice(0, 10) : 'no date';
      if (match.tarallayHistory === true) {
        console.log(`= ${match.title} (${when}): already in the history`);
        continue;
      }
      if (!args.dryRun) await events.updateOne({ _id: match._id }, { $set: { tarallayHistory: true } });
      console.log(`~ ${match.title} (${when}): ${args.dryRun ? 'would be marked' : 'marked'} as Tarallay history`);
    }
  }
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
