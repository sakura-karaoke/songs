// Writes, for every song list built into a world, the file that tells what is new since:  site/changes-v1/<list>.tsv
// It reads the feed the song service has had since October, so the service itself needs no change.   node songs.mjs [--strict]
//   lists/<list>.tsv   first line: slot <TAB> first number that is newer than the list; then ready D and R lines (library/changes.py writes them)
//   seen.json          which feed was read last, and the videos behind other versions
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
export const MOST_NEW=8000,MOST_TEXT=1_900_000,MOST_FEED=40_000_000,LEAST_SONGS=10_000,ASK=40;
const VIDEO=/^[\w-]{11}$/,LIST=/^([0-9a-f]{10})\.tsv$/,whole=s=>/^\d{1,9}$/.test(s??'');
const own=m=>Object.assign(new Error(m),{own:true}),hash=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,10),clean=s=>String(s??'').replace(/[\s\x00-\x1f\u2028\u2029]+/g,' ').trim();
/** One answer as text. Reads no further than `most`, follows no redirect, gives up after `wait`. */
async function ask(address,most,wait){
 const r=await fetch(address,{redirect:'manual',signal:AbortSignal.timeout(wait),headers:{'User-Agent':'song-list-copy'}});
 if(r.status!==200){await r.body?.cancel();throw own('answer '+r.status);}
 const parts=[];let size=0;for await(const p of r.body){if((size+=p.length)>most)throw own('answer too long');parts.push(p);}
 return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts));
}
/** The feed as songs, or an error when it is cut off or not what it says it is. A song with an impossible video id keeps its place and is not used. */
export function read(text,least=LEAST_SONGS){
 if(!text.endsWith('\nEND\n'))throw own('feed cut off');
 const l=text.split('\n'),head=l[0].split('\t');if(!/^AHK[23]$/.test(head[0])||!/^[\w:.-]{1,80}$/.test(head[1]??''))throw own('not the feed');
 const songs=[],others=[],videos=[];let ids=0;
 for(let i=1;i<l.length-2;i++){const p=l[i].split('\t');
  if(p[0]==='D'){if(!whole(p[3])||p.length<6)throw own('odd line in the feed');songs.push({video:VIDEO.test(p[2])?p[2]:'',slot:+p[3],title:clean(p[4]),artist:clean(p[5])});}
  else if(p[0]==='A'){if(!whole(p[1])||!whole(p[2]))throw own('odd line in the feed');others.push({song:+p[1],slot:+p[2]});}
  else if(p[0]==='V'){if(!whole(p[2]))throw own('odd line in the feed');videos.push({video:p[1],song:+p[2]});}
  else if(p[0]==='I')ids++;
 }
 if(songs.length!==+head[2]||videos.length!==+head[3]||ids!==+head[3]||songs.length+others.length!==+head[3]||[...others,...videos].some(x=>!songs[x.song]))throw own('feed does not add up');
 if(songs.length<least)throw own('feed has far too few songs');
 return {version:head[1],songs,others,videos};
}
/** The file a world reads: KP1 <TAB> list <TAB> check number <TAB> new songs, the D and R lines, the new songs with the newest first, END. */
export function write(list,ready,fresh){
 const lines=[];let size=ready.length;
 for(const n of [...fresh].sort((a,b)=>b.slot-a.slot)){if(lines.length>=MOST_NEW)break;if(!n.title||!n.video)continue;const line=`N\t${n.video}\t${n.slot}\t${n.title}\t${n.artist}\n`;if((size+=line.length)>MOST_TEXT)break;lines.push(line);}
 const body=ready+lines.join('')+'END\n';return `KP1\t${list}\t${hash(body)}\t${lines.length}\n${body}`;
}
export async function update({site,folder,wait=30_000,least,say=console.log}){
 const at=f=>path.join(folder,f),known={};
 for(const f of fs.readdirSync(at('lists'))){const list=LIST.exec(f)?.[1],text=fs.readFileSync(at('lists/'+f),'utf8'),cut=text.indexOf('\n')+1,first=/^slot\t(\d{1,6})\n$/.exec(text.slice(0,cut))?.[1],ready=text.slice(cut);
  if(!list||!first||ready.split('\n').some((l,i,a)=>i===a.length-1?l:!/^(D\t[\w-]{11}|R\t[\w-]{11}\t[^\t]+\t[^\t]*)$/.test(l)))throw new Error('lists/: a file is not as it should be');known[list]={slot:+first,ready};}
 const lists=hash(JSON.stringify(known)),seen=fs.existsSync(at('seen.json'))?JSON.parse(fs.readFileSync(at('seen.json'),'utf8')):{},put=(f,text)=>{fs.mkdirSync(path.dirname(at(f)),{recursive:true});fs.writeFileSync(at(f)+'.part',text);fs.renameSync(at(f)+'.part',at(f));};
 // The address of the service stays out of the public log: only our own words are written there, never those of an error.
 try{
  const now=JSON.parse(await ask(new URL('/world/catalog-version-v1.json',site),1000,wait)).catalog_version;
  if(now===seen.version&&lists===seen.lists){say('nothing new');return {changed:[],ok:true};}
  const feed=read(await ask(new URL('/world/catalog-v2.tsv',site),MOST_FEED,wait),least),from=Math.min(...Object.values(known).map(k=>k.slot));
  // Another version of a song that was there already: the feed has its number and its video, but not which belongs to which. The play address says it.
  const slots=seen.slots??{},of=new Map(feed.videos.map(v=>[v.video,v.song])),fresh=feed.songs.filter(s=>s.slot>=from);let left=0,asked=0;
  for(const o of feed.others){if(o.slot<from)continue;const song=feed.songs[o.song];
   if(!slots[o.slot]){if(asked>=ASK){left++;continue;}asked++;
    const r=await fetch(new URL('/world/play/v1/'+o.slot,site),{redirect:'manual',signal:AbortSignal.timeout(wait),headers:{'User-Agent':'song-list-copy'}});await r.body?.cancel();
    const video=/^https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})$/.exec(r.headers.get('location')??'')?.[1];if(r.status!==302||!video){left++;continue;}slots[o.slot]=video;}
   if(of.get(slots[o.slot])===o.song)fresh.push({video:slots[o.slot],slot:o.slot,title:song.title+' (other version)',artist:song.artist});}
  const changed=[];
  for(const [list,k] of Object.entries(known)){const f=`site/changes-v1/${list}.tsv`,text=write(list,k.ready,fresh.filter(s=>s.slot>=k.slot));
   if(!fs.existsSync(at(f))||fs.readFileSync(at(f),'utf8')!==text){put(f,text);changed.push(list);say(`${list}: ${text.split('\n',1)[0].split('\t')[3]} new songs, ${text.length} characters`);}}
  put('seen.json',JSON.stringify({version:left?'':feed.version,lists,slots})+'\n');if(left)say(left+' other versions wait for the next run');
  return {changed,ok:true};
 }catch(e){say(`::warning::${e.own?e.message:e.name==='TimeoutError'?'no answer in time':'no usable answer'}. The last good files stay.`);return {changed:[],ok:false};}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const site=process.env.SONG_SITE;if(!/^https:\/\/[\w.-]+\/?$/.test(site??'')){console.log('::error::SONG_SITE is missing or is not a plain https address.');process.exit(1);}
 const {changed,ok}=await update({site,folder:import.meta.dirname});
 if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,`changed=${changed.length>0}\n`);
 if(!ok&&process.argv.includes('--strict'))process.exitCode=1;
}
