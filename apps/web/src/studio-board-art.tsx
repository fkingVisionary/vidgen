import type { BoardHost, BoardStyle } from '@docengine/core';
import { useId, type ReactNode } from 'react';
import { StyleSketch } from './studio-wizard-art.tsx';
import './studio-board-art.css';

export const styleLabels: Record<BoardStyle, string> = {
  coast: 'Coastal', woodcut: 'Woodcut', blueprint: 'Blueprint', noir: 'Noir',
  paper: 'Cut paper', pastel: 'Pastel', desert: 'Desert', botanical: 'Botanical',
  orbit: 'Orbit', neon: 'Neon', monochrome: 'Monochrome', sunset: 'Sunset',
};

const safeColour = (hex: string) => /^#[a-f0-9]{6}$/i.test(hex) ? hex : '#22847b';
const skin = { amber: '#e59f65', tan: '#b4724c', umber: '#814833', rose: '#f0ba9a' };
const hair = { ink: '#1e2431', chestnut: '#703a2b', gold: '#e4a747', silver: '#d7d9d3' };

function Presenter({ host }: { host: BoardHost }) {
  const tone = skin[host.face];
  const colour = safeColour(host.color);
  const ink = '#192130';
  return <g strokeLinejoin="round" strokeLinecap="round">
    <path d="M-82 12q3-52 20-60l42-18h40l42 18q17 8 20 60Z" fill={colour} stroke={ink} strokeWidth="2"/>
    <path d="M0-61h21l40 16 14 57H0z" fill={ink} opacity=".18"/>
    <path d="M-18-87v27q16 24 36 0v-27Z" fill={tone} stroke={ink} strokeWidth="2"/>
    <path d="M-17-64q16 10 34 4v-22h-34Z" fill="#451a20" opacity=".3"/>
    {host.outfit === 'jacket' ? <>
      <path d="M-20-61q19 23 40 0L5 11H-6Z" fill="#fff2da"/>
      <path d="M-20-64-40-51l12 7-9 7L-4 7ZM20-64 40-51l-12 7 9 7L4 7Z" fill={ink} opacity=".62"/>
      <path d="M35-21h23l-5-6-10 4-4-5Z" fill="#f7ead6"/>
    </> : host.outfit === 'shirt' ? <>
      <path d="M-20-65 0-49l-19 9-12-18ZM20-65 0-49l19 9 12-18Z" fill="#fff2da"/>
      <path d="M0-48V0" stroke={ink} strokeWidth="2" opacity=".5"/>
      <circle cy="-27" r="2" fill="#fff2da"/><circle cy="-9" r="2" fill="#fff2da"/>
    </> : <>
      <path d="M-26-62Q0-27 26-62" fill="none" stroke={ink} strokeWidth="7" opacity=".55"/>
      <path d="M-61-17H62m-123 9H62" stroke="#fff2da" strokeWidth="4" opacity=".6"/>
    </>}
    <path d="M-52-25l3 27m101-27L49 2" fill="none" stroke={ink} strokeWidth="2" opacity=".45"/>
    <g stroke={ink} strokeWidth="2" fill={tone}>
      <ellipse cx="-36" cy="-105" rx="8" ry="11"/><ellipse cx="36" cy="-105" rx="8" ry="11"/>
      <path d="M-37-122Q-38-158 0-158t37 36l-3 22q-5 32-34 32t-34-32Z"/>
    </g>
    <path d="M15-152q25 36 2 78 16-8 17-34l2-15q0-24-21-29" fill="#481723" opacity=".17"/>
    {host.hair !== 'bare' && <g fill={hair[host.hairColor]} stroke={ink} strokeWidth="2">
      {host.hair === 'crop' && <path d="M-37-113q-12-54 37-54 48 0 37 54l-9-24q-30 7-55-2Z"/>}
      {host.hair === 'wave' && <path d="M-36-111q-17-37 2-45-2-21 30-16 20 7 35 2 20 0 12 20 10 21-7 39l-6-29q-28 19-58 3Z"/>}
      {host.hair === 'curls' && <path d="M-37-112q-17-2-10-21-13-18 7-24-1-17 18-14 10-16 25-5 19-10 25 6 20-4 20 17 14 12 1 23 1 15-13 17l-6-23q-8 3-13-3-14 11-23 1-11 8-20 1Z"/>}
    </g>}
    <path d="M-26-121q10-5 17 0m18 0q8-5 17 0" fill="none" stroke={ink} strokeWidth="3"/>
    {[-16,16].map(x => <g key={x}>
      <ellipse cx={x} cy="-109" rx="3" ry="4.5" fill={ink}/>
      <circle cx={x+1} cy="-111" r="1" fill="white"/>
    </g>)}
    <path d="M-1-108l-3 10 6 1m-12 8q9 9 20-1" stroke={ink} fill="none" strokeWidth="2.5"/>
    {host.glasses && <g stroke={ink} strokeWidth="3" fill="#f4fbff" fillOpacity=".1">
      <circle cy="-109" cx="-17" r="13"/><circle cy="-109" cx="17" r="13"/>
      <path d="M-4-110q4-3 8 0m-34-3-8-2m68 2 8-2" fill="none"/>
    </g>}
  </g>;
}

type Illustration = { style: BoardStyle; scene: number; accent: string; id: string };
const repeat = (count: number, draw: (n: number) => ReactNode) => Array.from({ length: count }, (_, i) => draw(i));

function Mountains({ scene, accent, id }: Illustration) {
  return <>
    <rect width="480" height="270" fill="#f4e2b9"/>
    <g stroke="#ad8960" strokeWidth="1" opacity=".75">
      {repeat(18, i => <path key={i} d={`M0 ${4+i*7}q180 9 480-3`}/>)}
    </g>
    <circle cx={202 + 47 * scene} cy={76 + scene * 6} r="55" fill="#c9472f"/>
    <path d="M0 164 77 94l37 21 37-35 62 43 64-66 22 14 27 46 48-16 46 35 60-40v174H0Z" fill={accent}/>
    <path d="M0 169 71 123l48 33 82-42 26 17 50-74 30 59 60 30 113-34v160H0Z" fill="#143b40"/>
    <path d="M146 154 205 119l-12 23 37-6 45-70-10 50-13-2-45 37 67-18-31 22 65 9-39 18-83-9Z" fill={`url(#${id}-lines)`}/>
    <path d="M0 143Q132 210 258 186T480 146V270H0Z" fill="#f2d69f"/>
    <path d="M0 150q114 21 200 69l60 4-85-26 102 16 203-54v111H0Z" fill="#11282c"/>
    {repeat(12, i => <path key={i} fill="#11282c" d="M0 0l-24 10 14-22h-8l14-26h-5l9-30 11 30H7l13 26h-8l12 22Z"
      transform={`translate(${i*43 + 9} ${195 + Math.min(i, 11-i)*8}) scale(${.3 + (i*7+scene)%9*.12})`}/>)}
    <path d="M0 212q120 10 172 50L0 236Zm480-30L256 264l224-44Z" fill={`url(#${id}-lines)`}/>
  </>;
}

function Skyline({ scene, accent, id, style }: Illustration) {
  const drawing = style === 'blueprint';
  const mono = style === 'monochrome';
  const light = drawing ? '#c7eff3' : mono ? '#faf7ee' : '#fbc65e';
  const ink = drawing ? '#184978' : mono ? '#1b1e23' : '#15192a';
  return <>
    <rect width="480" height="270" fill={drawing ? '#123c63' : mono ? '#e3e1de' : '#9b4858'}/>
    {drawing && <rect width="480" height="270" fill={`url(#${id}-grid)`}/>}
    <circle cx={198 + scene * 44} cy="99" r="75" fill={drawing ? 'none' : light} stroke={light} strokeWidth="1.5" strokeDasharray={drawing ? '8 5' : undefined}/>
    {drawing && <path d="M45 56h390M45 161h390M107 17v221m266-221v221M240 5v260M24 34h432v198H24Z" stroke="#86b3cc" fill="none" strokeDasharray="2 4"/>}
    {repeat(15, i => {
      const height = i === 7 ? 160 : 54 + ((i*27 + scene*41)%83);
      return <g key={i} transform={`translate(${i*33} ${220-height})`}>
        <path d={`M0 ${height}V0h5v-8h5v-9h9v9h6v8h7v${height}Z`} stroke={drawing ? light : 'none'} fill={ink} opacity={drawing || i%3 ? 1 : .72}/>
        {repeat(3, j => <path key={j} d={`M${7+j*9} 9v${height-18}`} stroke={light} strokeWidth={drawing ? 1 : 4} strokeDasharray={j%2 ? '4 5' : '8 8'} opacity={i%2 ? .8 : .45}/>)}
      </g>;
    })}
    <rect y="199" width="480" height="72" fill={ink}/>
    <path d="M0 129q47 60 96 0 79 68 144 0 68 68 144 0 48 60 96 0M0 179h480M95 111v108m145-108v108m145-108v108" stroke={drawing ? light : ink} fill="none" strokeWidth={drawing ? 2 : 8}/>
    <path d="M0 181h480" stroke={mono ? '#909598' : accent} strokeWidth="6"/>
    {repeat(17,i => <path key={i} d={`M${(i*67+scene*23)%460} ${208+i*3.7}h${i%2 ? 84 : 43}`} stroke={light} opacity=".65" strokeWidth={drawing ? 1 : 2}/>)}
    {mono && <path d="M0 40 216 270H0ZM480 81 295 270h185Z" fill="black" opacity=".35"/>}
    {!mono && !drawing && <path d="M26 22 231 185l-19 4ZM411 13 290 182l22 2Z" fill="#fff2bc" opacity=".38"/>}
  </>;
}

function Balloon({ scene, accent }: Illustration) {
  return <>
    <rect width="480" height="270" fill="#acdbe3"/>
    <circle cx="304" cy="89" r="62" fill="#fff0bb"/>
    {repeat(6,i => <path key={i} d="M-60 0Q-55-20-31-17C-28-52 22-61 33-24Q56-30 66 0Z"
      fill="#fff6ee" opacity=".9" transform={`translate(${(42+117*i)%500} ${55+(i*37)%139}) scale(${.6 + i*.14})`}/>)}
    <path d="M0 198Q80 91 211 190T480 124V270H0" fill="#e8a6aa"/>
    <path d="M0 245q122-115 275-46t205-3v74H0" fill="#c399c0"/>
    <path d="M0 220Q105 281 354 214T480 167V270H0" fill={accent}/>
    <g transform={`translate(${211+scene*25} ${104-19*scene})`}>
      <path d="M-42 0a42 42 0 0 1 84 0q0 24-31 54h-22Q-42 24-42 0" fill="#e96666"/>
      <path d="M0-42Q-49-29-8 54H8Q50-29 0-42" fill="#fff4d9"/>
      <path d="M0-42Q-15-23 0 54Q18-23 0-42" fill="#ea7a73"/>
      <path d="M-10 54l4 13H7l3-13" fill="none" stroke="#694b48" strokeWidth="2"/>
      <path d="M-10 65h20l-2 11H-8" fill="#694b48"/>
    </g>
  </>;
}

function Canyon({ scene, accent }: Illustration) {
  return <>
    <rect width="480" height="270" fill="#fac08a"/>
    <circle cx={216+scene*23} cy={73+scene*20} r="54" fill="#ffedb4"/>
    <path fill="#f6935a" d="M0 109L149 137l21-5 24 14 21-40 5-16h35l2 20 15 41 49-13 73 9 86-32v155H0Z"/>
    <path fill="#cf6141" d="M0 165l89-23 21-34 5-59h25l4 50 12 2 2-23h19l2 47 30 38 75-9 37-46 9-44h37l5 57 37 34 71-17v132H0Z"/>
    <path fill="#87363b" d="M115 49h18l-5 65 6 8-14 26 62 12-96-7 24-46Zm216 15h24l-12 50 6 14-22 25 78 19-142-2 54-48Z"/>
    <path fill="#f59a53" d="M0 176q113-21 247-4t233 2v96H0Z"/>
    <path fill={accent} d="M220 172q128 7 21 21c-85 11-18 29 40 37l66 40h-97q-152-66-22-80 101-10-8-18"/>
    <path fill="#54273a" d="M0 146q119 31 190 124H0Zm480 50q-90-14-164 74h164Z"/>
    <g stroke="#392139" strokeWidth="12" strokeLinecap="round" fill="none">
      <path d="M64 89v140m-24-92v24q0 10 24 10m27-53v23q0 9-27 9M408 160v84m-17-57v7q0 10 17 10"/>
      <path d="M-16 250q137-33 188 30m108 2q151-77 214-28" strokeWidth="35"/>
    </g>
  </>;
}

function Garden({ scene, accent }: Illustration) {
  return <>
    <rect width="480" height="270" fill="#0d3b33"/>
    <circle cx="240" cy="136" r="115" fill="#f6deaa"/>
    {repeat(12, i => <g key={i} transform={`translate(${i%2 ? 480 : 0} ${i*26}) scale(${i%2 ? -1 : 1} 1) rotate(${(i*19)%74-37})`}>
      <path d="M-25 0Q52-88 167 5Q74 72-25 0" fill={['#366b49',accent,'#4f8559'][i%3]}/>
      <path d="M-5 0 160 5M42 1l37-26M48 2l46 24M94 3l21-13M91 3l26 17" fill="none" stroke="#a7c388" strokeWidth="1.5"/>
    </g>)}
    <g transform={`translate(${240 + scene*13} ${147-scene*18}) rotate(${scene*18-20})`}>
      {[-1,1].map(sign => <g key={sign} transform={`scale(${sign} 1)`}>
        <path d="M0 5Q2-43 77-63Q109-7 48 5C101 47 20 83 0 19" fill="#293336"/>
        <path d="M6 1Q36-49 74-54Q79-5 6 1M7 9Q72-6 54 38Q27 69 7 9" fill="#ed7a40"/>
        <path d="M5 5Q39-3 70-49M9 9Q40 12 50 35M3-12Q0-33 18-42" stroke="#293336" strokeWidth="3" fill="none"/>
        <circle cx="50" cy="-22" r="6" fill="#ffe2a1"/>
      </g>)}
      <ellipse cy="8" rx="6" ry="29" fill="#182527"/>
    </g>
  </>;
}

function Horizon({ style, scene, accent, id }: Illustration) {
  const neon = style === 'neon';
  const ink = neon ? '#181635' : '#1f3043';
  const star = neon ? '#fd5c96' : '#fff199';
  return <>
    <rect width="480" height="270" fill={neon ? '#392161' : '#fa925e'}/>
    <circle cx={219+scene*24} cy={79+scene*26} r="80" fill={star}/>
    {neon && <path d="M0 0h480v270H0Z" fill={`url(#${id}-lines)`} opacity=".3"/>}
    <path fill={accent} opacity=".7" d="M0 48l93 80 47-12 58 47 51-14 37 6 60-68 61 27 73-37v99H0Z"/>
    <path fill={ink} d="M0 99l81 40 48-2 86 34 97-18 57-38 64-9 47-41v205H0Z"/>
    {neon ? <g stroke="#37e8e1" strokeWidth="1.5" opacity=".8">
      {repeat(17,i => <path key={i} d={`M${184+i*7} 177L${i*48-144} 272`}/>)}
      {repeat(8,i => <path key={i} d={`M0 ${177+i*i*1.9}H480`} stroke={i>4 ? '#e666dc' : '#4790d2'}/>)}
      <path d="M0 99l81 40 48-2 86 34 97-18 57-38 64-9 47-41" fill="none"/>
    </g> : <>
      {repeat(21,i => <path key={i} d={`M${i*83%414} ${175+i*4}h${27+i*2}`} stroke={i%2 ? '#f38769' : '#638899'} strokeWidth="2.5"/>)}
      <path d="M224 172h32l-13 6 33 6-57 3 65 8-50 4 21 6-91-10 57-2-16-5 28-7Z" fill="#ffc06f"/>
      <path fill={ink} d="M53 256Q124 131 109 66h5q10 71-38 193ZM111 69Q41 33 0 108q60-34 111-26Q79 107 82 148q21-50 41-69 48 13 61 42-8-55-61-54 51-54 96-34Q148-4 112 61 62 3 18 31q53-5 93 38"/>
      <path fill="#0d2130" d="M0 204q117 9 172 66H0Zm480 15q-92-4-130 51h130Z"/>
    </>}
  </>;
}

function Scenery(props: Illustration) {
  const { style, accent, scene } = props;
  switch (style) {
    case 'woodcut': return <Mountains {...props}/>;
    case 'noir': case 'monochrome': case 'blueprint': return <Skyline {...props}/>;
    case 'pastel': return <Balloon {...props}/>;
    case 'desert': return <Canyon {...props}/>;
    case 'botanical': return <Garden {...props}/>;
    case 'neon': case 'sunset': return <Horizon {...props}/>;
    case 'coast': case 'paper': case 'orbit':
      return <g className={scene === 0 && style === 'coast' ? 'board-art-coast' : undefined}
        transform={scene === 0 ? undefined : scene === 1 ? 'translate(-134 -24) scale(1.3)' : 'translate(480 -36) scale(-1.15 1.15)'}>
        <StyleSketch styleKey={style === 'orbit' ? 'cinematic' : style} accent={accent}/>
      </g>;
  }
}

/** Vector references only. Keep the subject in the centre strip when a portrait frame crops the sides. */
export function BoardArt({ style, scene, color, host }: {
  style: BoardStyle; scene: number; color: string; host: BoardHost | null;
}) {
  const id = 'board-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  return <svg width="100%" height="100%" viewBox="0 0 480 270" preserveAspectRatio="xMidYMid slice"
    aria-hidden="true" focusable="false" style={{display: 'block'}} xmlns="http://www.w3.org/2000/svg">
    <defs>
      <pattern id={id+'-grain'} width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="2" cy="1" r=".8" fill="#fff" opacity=".13"/></pattern>
      <pattern id={id+'-lines'} width="6" height="6" patternUnits="userSpaceOnUse"><path stroke="#f3dca2" d="M0 1H6"/></pattern>
      <pattern id={id+'-grid'} width="20" height="20" patternUnits="userSpaceOnUse"><path stroke="#3b6a95" d="M20 0H0v20" fill="none"/></pattern>
    </defs>
    <Scenery style={style} accent={safeColour(color)} scene={scene} id={id}/>
    {host && <g className="board-art-host" transform="translate(251 270) scale(.88)"><Presenter host={host}/></g>}
    <rect width="480" height="270" fill={`url(#${id}-grain)`}/>
  </svg>;
}

export function StylePicker({ value, color, onChange }: {
  value: BoardStyle; color: string; onChange: (style: BoardStyle) => void;
}) {
  return <div className="board-looks" role="group" aria-label="Illustration style">
    {(Object.keys(styleLabels) as BoardStyle[]).map(style => <button type="button" key={style} aria-pressed={value === style}
      onClick={() => onChange(style)}>
      <span className="board-print"><BoardArt style={style} scene={0} color={color} host={null}/></span>
      <span>{styleLabels[style]}</span>
    </button>)}
  </div>;
}

const firstHost: BoardHost = { name: '', face: 'tan', hair: 'wave', hairColor: 'ink', outfit: 'jacket', glasses: true, color: '#2c887f' };
const haircuts = { crop: 'Cropped', wave: 'Wavy', curls: 'Curly', bare: 'Shaved' };
const tops = { jacket: 'Jacket', sweater: 'Jumper', shirt: 'Shirt' };

function Swatches<K extends string>({ label, colours, value, update }: {
  label: string; colours: Record<K, string>; value: K; update: (value: K) => void;
}) {
  return <div className="board-swatches" role="group" aria-label={label}>
    <span>{label}</span>
    <div>{(Object.keys(colours) as K[]).map(key => <button type="button" key={key} aria-pressed={key === value}
      aria-label={label + ' ' + key} title={key} onClick={() => update(key)}><i style={{backgroundColor: colours[key]}}/></button>)}</div>
  </div>;
}

export function HostDesigner({ value, onChange }: { value: BoardHost | null; onChange: (host: BoardHost | null) => void }) {
  if (!value) return <div className="board-host-intro">
    <span>Give your scenes a recurring presenter.</span>
    <button type="button" onClick={() => onChange({ ...firstHost })}>Add host</button>
  </div>;
  const patch = (change: Partial<BoardHost>) => onChange({ ...value, ...change });
  return <div className="board-host">
    <div className="board-portrait">
      <svg viewBox="-105 -196 210 196" width="124" role="img" aria-label="Host preview">
        <circle cy="-92" r="102" fill="#fac78e"/><Presenter host={value}/>
      </svg>
      <label>Host name
        <input value={value.name} maxLength={48} aria-required="true" placeholder="Alex" onChange={e => patch({name:e.target.value})}/>
      </label>
    </div>
    <Swatches label="Skin tone" colours={skin} value={value.face} update={face => patch({face})}/>
    <label>Hair style
      <select value={value.hair} onChange={e => patch({hair:e.target.value as BoardHost['hair']})}>
        {Object.entries(haircuts).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    {value.hair !== 'bare' && <Swatches label="Hair colour" colours={hair} value={value.hairColor} update={hairColor => patch({hairColor})}/>}
    <label>Outfit
      <select value={value.outfit} onChange={e => patch({outfit:e.target.value as BoardHost['outfit']})}>
        {Object.entries(tops).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label>
    <label className="board-tint">Outfit colour
      <input type="color" value={safeColour(value.color)} onChange={e => patch({color:e.target.value})}/>
    </label>
    <label className="board-glasses"><input type="checkbox" checked={value.glasses} onChange={e => patch({glasses:e.target.checked})}/> Glasses</label>
    <button type="button" className="board-remove" onClick={() => onChange(null)}>Remove host</button>
  </div>;
}
