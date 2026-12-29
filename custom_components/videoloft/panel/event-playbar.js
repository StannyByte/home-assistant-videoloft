/** Shared recording seek control. The animated wave is purely decorative
 * playback progress, never a representation of sound or motion intensity.
 * Smart-marker positions come only from verified event detail intervals.
 */
export const EVENT_PLAYBAR_CSS = `
.vl-event-seek { --seek-progress:0%; --seek-track:3px; --seek-thumb:12px; position:relative; display:flex; flex:1; min-width:0; height:44px; }
.vl-event-seek .vl-event-seek-input { appearance:none; -webkit-appearance:none; position:relative; z-index:1; display:block; width:100%; min-width:0; height:44px; padding:0; margin:0; background:transparent; cursor:pointer; touch-action:pan-y; }
.vl-event-seek .vl-event-seek-input::-webkit-slider-runnable-track { height:var(--seek-track); background:transparent; }
.vl-event-seek .vl-event-seek-input::-webkit-slider-thumb { appearance:none; -webkit-appearance:none; width:var(--seek-thumb); height:var(--seek-thumb); margin-top:calc((var(--seek-track) - var(--seek-thumb))/2); border:0; border-radius:50%; background:transparent; box-shadow:none; }
.vl-event-seek .vl-event-seek-input::-moz-range-track,.vl-event-seek .vl-event-seek-input::-moz-range-progress { height:var(--seek-track); background:transparent; }
.vl-event-seek .vl-event-seek-input::-moz-range-thumb { width:var(--seek-thumb); height:var(--seek-thumb); border:0; border-radius:50%; background:transparent; }
.vl-event-seek-track { position:absolute; inset-inline:calc(var(--seek-thumb)/2); top:50%; height:var(--seek-track); translate:0 -50%; pointer-events:none; }
.vl-event-seek-track::before,.vl-event-seek-track::after { content:""; position:absolute; inset:0; border-radius:var(--seek-track); }
.vl-event-seek-track::before { background:color-mix(in oklab,var(--seek-text) 42%,var(--seek-surface)); clip-path:inset(0 0 0 var(--seek-progress)); }
.vl-event-seek-track::after { background:var(--seek-accent); clip-path:inset(0 calc(100% - var(--seek-progress)) 0 0); }
.vl-event-seek-thumb { position:absolute; z-index:1; top:50%; left:var(--seek-progress); translate:-50% -50%; width:var(--seek-thumb); height:var(--seek-thumb); border-radius:50%; background:var(--seek-accent); box-shadow:0 0 0 3px color-mix(in oklab,var(--seek-accent) 18%,transparent); }
.vl-event-seek[data-playing="true"]:not(:has(input:active)) .vl-event-seek-track::after {
  inset-block:-3px;
  mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='8' viewBox='0 0 20 8'%3E%3Cpath d='M-10 4C-6.67 6 -3.33 6 0 4S6.67 2 10 4S16.67 6 20 4S26.67 2 30 4' fill='none' stroke='black' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E") repeat-x center/20px 8px;
  animation:vl-event-seek-wave 2500ms linear infinite;
}
@keyframes vl-event-seek-wave { from {mask-position:0 center} to {mask-position:-20px center} }
@media(prefers-reduced-motion:reduce) {
  .vl-event-seek[data-playing="true"] .vl-event-seek-track::after {animation:none;mask:none;inset-block:0}
}
.vl-event-seek-markers { position:absolute; inset-inline:calc(var(--seek-thumb)/2); top:0; height:calc(50% - var(--seek-track)/2); z-index:2; pointer-events:none; }
.vl-event-seek button.vl-event-marker { position:absolute; top:0; width:20px; min-width:0; height:100%; min-height:0; padding:0; border:0; border-radius:0; box-shadow:none; background:transparent; transform:translateX(-50%); pointer-events:auto; cursor:pointer; }
.vl-event-seek button.vl-event-marker i { display:block; position:absolute; left:50%; bottom:0; translate:-50% 0; width:3px; height:5px; border-radius:2px; background:var(--seek-person,var(--vl-kind-person,oklch(0.76 0.14 5))); }
.vl-event-seek button.vl-event-marker[data-kind="vehicle"] i { background:var(--seek-vehicle,var(--vl-kind-vehicle,oklch(0.82 0.13 85))); }
.vl-event-marker:focus-visible { outline:2px solid var(--seek-text); outline-offset:1px; }
.vl-event-seek input:focus-visible { outline:2px solid var(--seek-accent); outline-offset:2px; border-radius:4px; }
@media(max-width:360px) { .vl-event-clock-total { display:none; } }
`;

const SVG_NS = "http://www.w3.org/2000/svg";
const GLYPHS = {
  back:[["path","M19 12H5"],["path","m11 6-6 6 6 6"]],
  live:[["path","M3 12h11M9 7l5 5-5 5"],["circle","19.5 12 2"]],
  play:[["path","m9 5 11 7-11 7Z"]],
  pause:[["path","M8 5v14M16 5v14"]],
  sound:[["path","m11 4-6 5H2v6h3l6 5ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"]],
  mute:[["path","m11 4-6 5H2v6h3l6 5ZM16 9l6 6m0-6-6 6"]],
  fullscreen:[["path","M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"]],
  download:[["path","M12 4v11m-5-5 5 5 5-5M5 20h14"]],
  options:[["path","M4 7h8M16 7h4M4 12h2M10 12h10M4 17h6M14 17h6"],["circle","14 7 2"],["circle","8 12 2"],["circle","12 17 2"]],
  close:[["path","m6 6 12 12M18 6 6 18"]],
  info:[["circle","12 12 8.5"],["path","M12 11v5"],["circle","12 8 .8"]]
};
export function eventPlayerIcon(name) {
  const svg=document.createElementNS(SVG_NS,"svg");
  for (const [key,value] of Object.entries({viewBox:"0 0 24 24",width:"19",height:"19",fill:"none",stroke:"currentColor","stroke-width":"1.6","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true",focusable:"false"})) svg.setAttribute(key,value);
  for (const [tag,value] of GLYPHS[name] || GLYPHS.play) {
    const node=document.createElementNS(SVG_NS,tag);
    if(tag==="circle"){ const [cx,cy,r]=value.split(" "); node.setAttribute("cx",cx);node.setAttribute("cy",cy);node.setAttribute("r",r); }
    else node.setAttribute("d",value);
    svg.append(node);
  }
  return svg;
}
function clock(seconds) {
  const value=Math.floor(Math.max(0,Number.isFinite(seconds)?seconds:0));
  return `${Math.floor(value/60)}:${String(value%60).padStart(2,"0")}`;
}
/** One focusable native range plus purely visual, frame-accurate layer. */
export function createEventSeek(input, onSeek) {
  const shell=document.createElement("div");shell.className="vl-event-seek";
  const track=document.createElement("span");track.className="vl-event-seek-track";track.setAttribute("aria-hidden","true");
  const thumb=document.createElement("span");thumb.className="vl-event-seek-thumb";track.append(thumb);
  const marks=document.createElement("div");marks.className="vl-event-seek-markers";
  input.classList.add("vl-event-seek-input");
  input.type="range";input.min="0";input.max="1";input.step="0.0001";input.value="0";
  shell.append(track,input,marks);
  let dragging=false,duration=0,markers=[],start=0,lastDuration=-1;
  const paint=(fraction)=>{shell.style.setProperty("--seek-progress",`${Math.max(0,Math.min(1,fraction))*100}%`);};
  const end=()=>{dragging=false;};
  input.addEventListener("pointerdown",()=>{dragging=true;});
  for(const name of ["pointerup","pointercancel","lostpointercapture","blur"])input.addEventListener(name,end);
  input.addEventListener("input",()=>{
    paint(Number(input.value));if(duration>0)onSeek(Number(input.value)*duration);
  });
  const renderMarkers=()=>{
    marks.replaceChildren();
    if(!(duration>0) || !Number.isFinite(start))return;
    for (const item of markers) {
      if (!item || !["person","vehicle"].includes(item.label) || !Number.isFinite(item.start_ms) || !Number.isFinite(item.end_ms) || item.end_ms<item.start_ms)continue;
      const seconds=(item.start_ms-start)/1000;
      if(seconds<0 || seconds>=duration)continue;
      const button=document.createElement("button");button.type="button";button.className="vl-event-marker";button.dataset.kind=item.label;
      button.style.left=`${seconds/duration*100}%`;
      const label=`${item.label[0].toUpperCase()+item.label.slice(1)} detected at ${clock(seconds)}`;
      button.title=label;button.setAttribute("aria-label",label);
      const tick=document.createElement("i");tick.setAttribute("aria-hidden","true");button.append(tick);
      button.addEventListener("click",()=>{if(input.disabled)return;input.value=String(seconds/duration);paint(seconds/duration);onSeek(seconds);});
      marks.append(button);
    }
  };
  return {shell,input,
    setMarkers(rows,eventStart){markers=Array.isArray(rows)?rows.slice(0,200):[];start=eventStart;renderMarkers();},
    update(time,nextDuration,playing,enabled){
      duration=Number.isFinite(nextDuration)&&nextDuration>0?nextDuration:0;
      input.disabled=!enabled||!duration;
      shell.dataset.playing=String(Boolean(playing&&!dragging&&duration));
      if(duration!==lastDuration){lastDuration=duration;renderMarkers();}
      if(!dragging){const fraction=duration?Math.max(0,Math.min(1,time/duration)):0;input.value=String(fraction);paint(fraction);}
      const label=`${clock(time)} of ${clock(duration)}`;
      if(input.getAttribute("aria-valuetext")!==label)input.setAttribute("aria-valuetext",label);
    }
  };
}
