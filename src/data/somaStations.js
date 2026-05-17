// SomaFM station catalog.
// All streams use the HTTPS-secure ICEcast endpoint at ice*.somafm.com so
// browsers will play them in production over HTTPS. Slugs come from
// SomaFM's published channel list.
//
// To add a station, append a row. Each row needs:
//   id           — stable internal id
//   name         — short display name (used by the VCR LED display)
//   slug         — SomaFM channel slug (matches stream URL path)
//   description  — one-line blurb (shown when station info is requested)
//   streamUrl    — HTTPS 128 kbps MP3 stream URL
//
// The DEFAULT station is the one whose `id` equals DEFAULT_STATION_ID.
//
// SPECIAL ENTRY: the first entry has id 'off' and acts as the "RADIO
// OFF" station. The hook treats it as a non-station — no streamUrl,
// no playback. When the user navigates to it via the VCR station
// up/down rocker, the radio goes silent. Navigating off it turns
// the radio back on.

export const DEFAULT_STATION_ID = 'u80s';
export const RADIO_OFF_STATION_ID = 'off';

const STREAM = (slug) => `https://ice1.somafm.com/${slug}-128-mp3`;

const stations = [
  {
    id: 'off',
    name: 'RADIO OFF',
    slug: 'off',
    description: 'Radio is off.',
    streamUrl: null,
  },
  {
    id: 'u80s',
    name: 'UNDERGROUND 80s',
    slug: 'u80s',
    description: 'New Wave, Industrial, Synthpop, EBM and other underground sounds of the 80s.',
    streamUrl: STREAM('u80s'),
  },
  {
    id: 'groovesalad',
    name: 'GROOVE SALAD',
    slug: 'groovesalad',
    description: 'A nicely chilled plate of ambient/downtempo beats and grooves.',
    streamUrl: STREAM('groovesalad'),
  },
  {
    id: 'dronezone',
    name: 'DRONE ZONE',
    slug: 'dronezone',
    description: 'Served best chilled, safe with most medications. Atmospheric textures with minimal beats.',
    streamUrl: STREAM('dronezone'),
  },
  {
    id: 'deepspaceone',
    name: 'DEEP SPACE ONE',
    slug: 'deepspaceone',
    description: 'Deep ambient electronic, experimental and space music. For inner and outer space.',
    streamUrl: STREAM('deepspaceone'),
  },
  {
    id: 'lush',
    name: 'LUSH',
    slug: 'lush',
    description: 'Sensuous and mellow vocals, mostly female, with an electronic influence.',
    streamUrl: STREAM('lush'),
  },
  {
    id: 'indiepop',
    name: 'INDIE POP ROCKS!',
    slug: 'indiepop',
    description: 'New and classic favorite indie pop tracks.',
    streamUrl: STREAM('indiepop'),
  },
  {
    id: 'secretagent',
    name: 'SECRET AGENT',
    slug: 'secretagent',
    description: 'The soundtrack for your stylish, mysterious, dangerous life. For Spies and PIs too!',
    streamUrl: STREAM('secretagent'),
  },
  {
    id: 'defcon',
    name: 'DEF CON RADIO',
    slug: 'defcon',
    description: 'Music for hacking the planet. DEF CON Convention\'s in-house station.',
    streamUrl: STREAM('defcon'),
  },
  {
    id: 'missioncontrol',
    name: 'MISSION CONTROL',
    slug: 'missioncontrol',
    description: 'Celebrating NASA and Space Explorers everywhere.',
    streamUrl: STREAM('missioncontrol'),
  },
  {
    id: 'thetrip',
    name: 'THE TRIP',
    slug: 'thetrip',
    description: 'Progressive house / trance. Tip top tunes.',
    streamUrl: STREAM('thetrip'),
  },
  {
    id: 'bootliquor',
    name: 'BOOT LIQUOR',
    slug: 'bootliquor',
    description: 'Americana Roots music for Cowhands, Cowpokes, and Cowtippers.',
    streamUrl: STREAM('bootliquor'),
  },
  {
    id: 'beatblender',
    name: 'BEAT BLENDER',
    slug: 'beatblender',
    description: 'A late night blend of deep-house and downtempo chill.',
    streamUrl: STREAM('beatblender'),
  },
  {
    id: 'folkfwd',
    name: 'FOLK FORWARD',
    slug: 'folkfwd',
    description: 'Indie Folk, Alt-folk and the occasional folk classics.',
    streamUrl: STREAM('folkfwd'),
  },
  {
    id: 'cliqhop',
    name: 'CLIQHOP IDM',
    slug: 'cliqhop',
    description: 'Blips\'n\'beeps backed mostly w/ beats. Intelligent Dance Music.',
    streamUrl: STREAM('cliqhop'),
  },
  {
    id: 'reggae',
    name: 'HEAVYWEIGHT REGGAE',
    slug: 'reggae',
    description: 'Reggae, Ska, Rocksteady classic and deep tracks.',
    streamUrl: STREAM('reggae'),
  },
  {
    id: 'metal',
    name: 'METAL DETECTOR',
    slug: 'metal',
    description: 'From black to doom, prog to sludge, thrash to post — including 70s rock.',
    streamUrl: STREAM('metal'),
  },
  {
    id: 'doomed',
    name: 'DOOMED',
    slug: 'doomed',
    description: 'Dark, doomy ambient haunted soundscapes.',
    streamUrl: STREAM('doomed'),
  },
  {
    id: 'vaporwaves',
    name: 'VAPORWAVES',
    slug: 'vaporwaves',
    description: 'All Vaporwave. All the time.',
    streamUrl: STREAM('vaporwaves'),
  },
  {
    id: 'spacestation',
    name: 'SPACE STATION SOMA',
    slug: 'spacestation',
    description: 'Tune in, turn on, space out. Spaced-out ambient and mid-tempo electronica.',
    streamUrl: STREAM('spacestation'),
  },
  {
    id: 'suburbsofgoa',
    name: 'SUBURBS OF GOA',
    slug: 'suburbsofgoa',
    description: 'Desi-influenced Asian world beats and beyond.',
    streamUrl: STREAM('suburbsofgoa'),
  },
  {
    id: 'bagel',
    name: 'BAGEL RADIO',
    slug: 'bagel',
    description: 'What alt-rock would sound like if it didn\'t suck.',
    streamUrl: STREAM('bagel'),
  },
  {
    id: 'illstreet',
    name: 'ILLINOIS STREET LOUNGE',
    slug: 'illstreet',
    description: 'Classic bachelor pad, playful exotica and vintage music of tomorrow.',
    streamUrl: STREAM('illstreet'),
  },
  {
    id: 'seventies',
    name: 'LEFT COAST 70s',
    slug: 'seventies',
    description: 'Mellow album rock from the Seventies. Yacht not required.',
    streamUrl: STREAM('seventies'),
  },
  {
    id: 'sonicuniverse',
    name: 'SONIC UNIVERSE',
    slug: 'sonicuniverse',
    description: 'Transcending the world of jazz with eclectic, avant-garde takes.',
    streamUrl: STREAM('sonicuniverse'),
  },
  {
    id: 'thistle',
    name: 'THISTLERADIO',
    slug: 'thistle',
    description: 'Exploring music from Celtic roots and branches.',
    streamUrl: STREAM('thistle'),
  },
  {
    id: 'tikitime',
    name: 'TIKI TIME',
    slug: 'tikitime',
    description: 'Tropical, mid-century retro fun.',
    streamUrl: STREAM('tikitime'),
  },
  {
    id: '7soul',
    name: 'SEVEN INCH SOUL',
    slug: '7soul',
    description: 'Vintage Soul tracks from the original 45 RPM vinyl.',
    streamUrl: STREAM('7soul'),
  },
  {
    id: 'jollysoul',
    name: 'JOLLY OL\' SOUL',
    slug: 'jollysoul',
    description: 'Where we cut right to the soul of the season — seasonal.',
    streamUrl: STREAM('jollysoul'),
  },
  {
    id: 'earwaves',
    name: 'EARWAVES',
    slug: 'earwaves',
    description: 'Spotlighting independent and experimental music from underrepresented voices.',
    streamUrl: STREAM('earwaves'),
  },
];

export default stations;
