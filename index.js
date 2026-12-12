const { Client, GatewayIntentBits, Events, SlashCommandBuilder, REST, Routes } = require('discord.js');
const {
  joinVoiceChannel, createAudioPlayer, createAudioResource, StreamType,
  AudioPlayerStatus, VoiceConnectionStatus, entersState
} = require('@discordjs/voice');
const ffmpeg = require('@ffmpeg-installer/ffmpeg');
const http = require('http');

process.env.FFMPEG_PATH = ffmpeg.path;

let ytdl = null, ytSearch = null;
try { ytdl = require('@distube/ytdl-core'); } catch (e) { console.log('ytdl absent'); }
try { ytSearch = require('youtube-sr').default; } catch (e) { console.log('recherche absente'); }

const TOKEN = process.env.DISCORD_TOKEN;
const VOICE_CHANNEL_ID = process.env.VOICE_CHANNEL_ID || '1581414985261912138';
const CLIENT_ID = process.env.CLIENT_ID || '1581413923490373745';
const PORT = process.env.PORT || 3000;

if (!TOKEN) { console.error('DISCORD_TOKEN manquant'); process.exit(1); }

const RADIOS = [
  { title: 'Underground 80s', url: 'https://ice1.somafm.com/u80s-128-mp3' },
  { title: 'PopTron', url: 'https://ice1.somafm.com/poptron-128-mp3' },
  { title: 'Indie Pop Rocks', url: 'https://ice1.somafm.com/indiepop-128-mp3' },
  { title: 'Left Coast 70s', url: 'https://ice1.somafm.com/seventies-128-mp3' },
  { title: 'Beat Blender', url: 'https://ice1.somafm.com/blender-128-mp3' }
];

let last = -1;
let player = null;
let connection = null;
let current = 'aucune musique';

function log(m) { console.log('[' + new Date().toISOString() + '] ' + m); }
log('ffmpeg : ' + ffmpeg.path);

function pickRadio() {
  let i = Math.floor(Math.random() * RADIOS.length);
  if (i === last) i = (i + 1) % RADIOS.length;
  last = i;
  return RADIOS[i];
}

function playRadio() {
  if (!connection || !player) return;
  const r = pickRadio();
  try {
    const res = createAudioResource(r.url, { inputType: StreamType.Arbitrary, inlineVolume: false });
    player.play(res);
    current = r.title;
    log('Radio : ' + r.title);
    if (client.user) client.user.setActivity('Radio ' + r.title, { type: 2 });
  } catch (e) {
    log('radio impossible : ' + e.message);
    setTimeout(playRadio, 5000);
  }
}

async function playQuery(query) {
  if (!ytSearch || !ytdl) throw new Error('lecteur YouTube indisponible sur cet hebergement');
  const res = await ytSearch.search(query, { limit: 1, type: 'video' });
  if (!res || !res[0]) throw new Error('aucun resultat');
  const v = res[0];
  const url = 'https://www.youtube.com/watch?v=' + v.id;
  const stream = ytdl(url, { filter: 'audioonly', quality: 'highestaudio', highWaterMark: 1 << 25 });
  stream.on('error', (e) => { log('flux : ' + e.message); setTimeout(playRadio, 4000); });
  player.play(createAudioResource(stream, { inputType: StreamType.Arbitrary }));
  current = v.title;
  log('Demande : ' + v.title);
  if (client.user) client.user.setActivity(String(v.title).slice(0, 100), { type: 2 });
  return v.title;
}

function ensurePlayer() {
  if (player) return player;
  player = createAudioPlayer();
  player.on(AudioPlayerStatus.Idle, () => setTimeout(playRadio, 2000));
  player.on('error', (e) => { log('player : ' + (e && e.message)); setTimeout(playRadio, 5000); });
  return player;
}

async function connectGuild(guild, retry) {
  const ch = guild.channels.cache.get(VOICE_CHANNEL_ID);
  if (!ch) { log('salon ' + VOICE_CHANNEL_ID + ' introuvable'); return; }
  try {
    connection = joinVoiceChannel({
      channelId: ch.id, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false, selfMute: false
    });
    log('connecte a ' + ch.name);
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000)
        ]);
      } catch (e) {
        try { connection.destroy(); } catch (err) {}
        connection = null;
        setTimeout(() => connectGuild(guild, true), 5000);
      }
    });
    connection.subscribe(ensurePlayer());
    playRadio();
  } catch (e) {
    log('connexion impossible : ' + e.message);
    if (retry) setTimeout(() => connectGuild(guild, false), 8000);
  }
}

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });

client.once(Events.ClientReady, async () => {
  log('connecte : ' + client.user.tag);
  for (const g of client.guilds.cache.values()) connectGuild(g, true);
  try {
    const cmds = [
      new SlashCommandBuilder().setName('music')
        .setDescription('Joue la musique de ton choix')
        .addStringOption(o => o.setName('titre').setDescription('Nom de la musique ou lien').setRequired(true))
        .toJSON(),
      new SlashCommandBuilder().setName('radio').setDescription('Affiche ce qui est en cours').toJSON(),
      new SlashCommandBuilder().setName('suivant').setDescription('Musique au hasard').toJSON()
    ];
    await new REST({ version: '10' }).setToken(TOKEN)
      .put(Routes.applicationCommands(CLIENT_ID), { body: cmds });
    log('commandes enregistrees');
  } catch (e) { log('commandes : ' + e.message); }
});

client.on(Events.InteractionCreate, async (i) => {
  if (!i.isChatInputCommand()) return;
  if (i.commandName === 'music') {
    const q = i.options.getString('titre');
    await i.deferReply();
    try {
      const title = await playQuery(q);
      await i.editReply({ content: 'En lecture : **' + title + '**' });
    } catch (e) {
      await i.editReply({ content: 'Lecture impossible : ' + e.message });
    }
  } else if (i.commandName === 'radio') {
    await i.reply({ content: 'En cours : **' + current + '**', ephemeral: true });
  } else if (i.commandName === 'suivant') {
    playRadio();
    await i.reply({ content: 'Musique au hasard lancee.', ephemeral: true });
  }
});

client.on(Events.GuildCreate, (g) => connectGuild(g, true));
client.on('error', (e) => log('client : ' + e.message));
process.on('unhandledRejection', (e) => log('rejet : ' + e));
process.on('uncaughtException', (e) => log('exception : ' + (e && e.message)));

http.createServer((q, s) => { s.writeHead(200); s.end('ok'); }).listen(PORT, () => log('keep-alive ' + PORT));

client.login(TOKEN);
