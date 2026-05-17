// Channel list driving the TV's content states.
//
// Order (per latest spec):
//   1. Let's Buy the Seahawks      (CH 01)
//   2. Swamp Molly Radio           (CH 02)
//   3. Salmon Days Radio           (CH 03)
//   4. Place Needles               (CH 04)
//   5. Our Frasier Remake          (CH 05)
//   6. All Matches                 (CH 06)
//   7. Pictures of Cows            (CH 07)
//
// All entries are project channels. Channel 0 in the previous build was
// a "home" slate; the user removed that idea in the latest pass — every
// channel is now a navigable project card.

// Each `description` is the short, one-phrase blurb that appears next to
// the title in the TV Guide row — written in the same compressed, all-caps
// style as a real cable-guide synopsis. Kept under ~38 chars so the column
// never wraps on the TV's 768-wide texture.

const projects = [
  {
    id: 'seahawks',
    type: 'project',
    title: "LET'S BUY THE SEAHAWKS",
    description: 'A FAN-OWNED BID FOR SEATTLE',
    url: 'https://letsbuytheseahawks.org/',
    channel: '01',
  },
  {
    id: 'swamp-molly',
    type: 'project',
    title: 'SWAMP MOLLY RADIO',
    description: 'LATE-NIGHT BAYOU BROADCAST',
    url: 'https://swampmolly.makaylagay.com/',
    channel: '02',
  },
  {
    id: 'salmon-days',
    type: 'project',
    title: 'SALMON DAYS RADIO',
    description: 'SMALL-TOWN FESTIVAL DISPATCHES',
    url: null, // TODO: insert URL once site is live
    channel: '03',
    placeholder: true,
  },
  {
    id: 'place-needles',
    type: 'project',
    title: 'PLACE NEEDLES',
    description: 'A SECOND SPACE NEEDLE GAME',
    url: 'https://two-space-needles.vercel.app/',
    channel: '04',
  },
  {
    id: 'frasier-remake',
    type: 'project',
    title: 'OUR FRASIER REMAKE',
    description: 'AN UNAUTHORIZED REIMAGINING',
    url: 'https://ourfrasierremake.framer.website/',
    channel: '05',
  },
  {
    id: 'all-matches',
    type: 'project',
    title: 'ALL MATCHES',
    description: 'EVERY MATCH, ONE SCREEN',
    url: 'https://all-matches.vercel.app/',
    channel: '06',
  },
  {
    id: 'pictures-of-cows',
    type: 'project',
    title: 'PICTURES OF COWS',
    description: 'A QUIET PHOTOGRAPHIC SURVEY',
    url: 'https://pictures-of-cows.vercel.app/',
    channel: '07',
  },
];

export default projects;
