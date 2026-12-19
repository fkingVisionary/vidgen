import { useId } from 'react';

type Palette = { id: string };
const fill = (id: string) => 'url(#' + id + ')';
const scatter = (seed: number) => ((seed * 193 + seed ** 2 * 73) % 991) / 991;

function Wash({ id, colours }: Palette & { colours: string[] }) {
  return <linearGradient id={id} x2="0" y2="1">
    {colours.map((colour, i) => <stop key={i} offset={i / (colours.length - 1)} stopColor={colour}/>)}
  </linearGradient>;
}

function Coast({ id }: Palette) {
  return <>
    <defs>
      <Wash id={id + 'sky'} colours={['#29455c', '#7296a1', '#e3b195', '#ffb175', '#ffcf8c']}/>
      <Wash id={id + 'sea'} colours={['#779597', '#285e71', '#0b3449', '#0b1b2c']}/>
      <radialGradient id={id + 'glow'}>
        <stop stopColor="#fffccc"/><stop offset=".39" stopColor="#ffba6d" stopOpacity=".92"/>
        <stop offset="1" stopColor="#ff9848" stopOpacity="0"/>
      </radialGradient>
      <linearGradient id={id + 'beam'}>
        <stop stopColor="#ffe7aa" stopOpacity="0"/><stop offset="1" stopColor="#fff6c2" stopOpacity=".96"/>
      </linearGradient>
      <path id={id + 'bird'} d="M-24-6Q-13-9 0 1Q9-11 26-12Q10-7 1 6H-1Q-12-4-24-6" fill="#233541"/>
    </defs>
    <rect width="960" height="308" fill={fill(id + 'sky')}/>
    <circle cx="306" cy="239" r="278" fill={fill(id + 'glow')}/>
    <g className="reel-sun"><circle cx="306" cy="239" r="75" fill="#fff4c3"/></g>
    <g fill="#365666" opacity=".74">
      <path d="M0 39l80 10 50 36 79 16 20 18 88 5-203 12-42 11-72-2zM960 0H514l48 18 42-4 40 18 92 4 89 44 135 4z"/>
      <path d="M960 105l-82-8-26 12-60 2-19 21-95 10 282 8zM0 164l63-7 79 8 55 22 65 3-120 5-61-9-81 2z"/>
    </g>
    <path fill="#ffcf9c" opacity=".86" d="M0 142l166-9 103-2-157 8zM960 152l-245-11-126 8 162-3zM0 202l169-8 93 3-125 3zM340 174l92-6 32-9 101 5-129 7zM158 259l162-9 79 4zM743 228l-120-12-170 5z"/>
    <path fill="#966b65" opacity=".74" d="M0 278l45-22 31 6 18-9 62 11 26 18 69 11 17 14H0zm960-64-154 33-102 21-78-1-71 24-54 4-21 12h480z"/>
    <path fill="#415563" d="M0 245l44 22 34 3 20 16 69 9 18 10H0zm960-21-150 39-115 15-68 29h333z"/>
    <rect y="305" width="960" height="235" fill={fill(id+'sea')}/>
    <path fill="#ffbe77" d="M0 305h534l-124 4-72-1-133 2z"/>
    <g className="reel-glitter">
      {Array.from({length: 94}, (_, i) => {
        const t = i / 94;
        const x = 303 + (scatter(i) - .5) * (125 + 155*t);
        const y = 307 + 147*t;
        return <path key={i} fill={i % 3 ? '#ffb877' : '#ffecb2'} opacity={1-t*.8}
          d={`M${x} ${y}l${5 + scatter(i+10)*64} ${t*2}l-35 ${1.5+t*1.9}z`}/>;
      })}
    </g>
    <g stroke="#bfdad7" opacity=".66">
      {Array.from({length: 65}, (_, i) => <path key={i} d={`M${scatter(i)*710} ${312 + scatter(i+8)*160}l${10+i%32} -1`}/>)}
    </g>
    <g className="reel-sail">
      <path fill="#172d3a" d="M141 345h59l-13 8h-38zm31-55h2v56h-2z"/>
      <path fill="#fff3c7" d="M169 297v42h-26q16-13 26-42zm9 9 18 31h-18z"/>
      <path stroke="#ffc483" strokeWidth="2" d="M156 356h38m-41 4h29m-24 4h21m-15 6h13"/>
    </g>
    <path fill="#263e4a" d="M960 280l-89-4-53 16-95-2-92 15-54 47-50 2-45 53-48 7-52 57-68 19-66 50h712z"/>
    <path fill="#e49b60" d="M452 431l78-79 41 1 61-53 55-7 49-6 73-2 59-14 92 6v22l-149 3-119 12-81 26-42 32-36-2z"/>
    <path fill="#0d2535" d="M325 540l65-49 42-21 33-32 52-27 44-51 42-20 76-18 17-17 102-1 55-16 107-3v255z"/>
    <path fill="#315161" d="M512 428l66-60 50-11-67 48zm55 23 67-80 23-1-24 42zm-8 58 117-89 21-59 48-7 55-31-64 55-35 65zM759 426l62-69 55-33 17-24 42-3-35 34z"/>
    <path fill="#99654d" d="M419 462l34-44 36-7-14 19zm246-133-21 26-34 8 15-11zm40 6 39-23-51 7zm82-9 34-26 11 2z"/>
    <g fill="#f5dbad">
      <path d="M737 285v-43l27-24 75 8 20 17v38z"/>
      <path d="M640 297l17-139h47l17 137z"/>
    </g>
    <path fill="#c0452d" d="M652 200q29 3 58 0l4 35q-38 4-66 0zm83 43 27-26 74 2 27 26-74 1-26-23-24 23z"/>
    <path fill="#223647" opacity=".78" d="M679 297l4-136h21l17 134zm109-51h73v37l-73 2z"/>
    <path fill="#102535" d="M654 164l-12-16h78l-16 16zm-13-24h80v10h-80zm18-9V94h44v37h8v10h-62v-10zm-5-39q12-17 25-19V55h3v18q14 2 26 19zm10 165h8v15h-8zm4-81h6v11h-6zm84 83h8v23h-8zm15-10h8v10h-8z"/>
    <g fill="#ffdf89">
      <path d="M663 97h36v30h-36zm134 155h7v11h-7zm18 0h7v11h-7zm18 0h7v11h-7z"/>
      <circle cx="680" cy="112" r="44" opacity=".19"/>
      <circle cx="680" cy="112" r="11" fill="#fff"/>
    </g>
    <path fill="none" stroke="#102535" strokeWidth="2.8" d="M643 144v-20h76v20m-68-20v19m59-19v19m-36-49v36m14 0V94m-42 39h67m-53 21h42"/>
    <path className="reel-light" fill={fill(id+'beam')} d="M675 108 222 36v165l453-86z"/>
    <g className="reel-gulls">
      <use href={`#${id}bird`} transform="translate(438 172) rotate(-9)"/>
      <use href={`#${id}bird`} transform="translate(486 134) rotate(14) scale(.65)"/>
      <use href={`#${id}bird`} transform="translate(527 160) scale(.49)"/>
      <use href={`#${id}bird`} transform="translate(391 197) rotate(-5) scale(.46)"/>
    </g>
    <path fill="#0a1b26" d="M960 378l-56 21-34-4-52 36-53 4-52 37-31-21-41 39-97 10-88 40h504zM0 407l63 40 49-7 25 29 59 12 57 59H0z"/>
  </>;
}

function Camel({ position }: { position: string }) {
  return <g transform={position}>
    <path d="M-48-61q3-10 15-4l10 24 12-2q12-29 25-5l14 4 7 7 4 25-6-16-9 5-11-4q-14 6-22 1l-14-1-13-31-9 2z"/>
    <path className="reel-stride" d="M-23-34l-6 16-9 14-4 4h8l11-16 7-14zm37 0L9-15 3 0h7l5-16 7-14z"/>
    <path className="reel-stride reel-stride-back" d="M-19-29l6 28h7l-4-4-2-27zm40-3 9 16 1 11-3 5h8l-1-18-5-17z"/>
  </g>;
}

function Desert({ id }: Palette) {
  return <>
    <defs>
      <Wash id={id+'sky'} colours={['#a44841', '#f58947', '#ffd989']}/>
      <Wash id={id+'sand'} colours={['#f09847', '#ac4125', '#441832']}/>
    </defs>
    <rect width="960" height="310" fill={fill(id+'sky')}/>
    <g className="reel-sun"><circle cx="618" cy="205" r="124" fill="#ffe3a0"/></g>
    <path fill="#ffd487" opacity=".62" d="M612 139l103-11 166-5 79-17v13l-133 11zM0 87l120 19 164 5 105 10-247-7L0 96zm161 75 71-13 126-7-112 13z"/>
    <path fill="#bc613b" d="M0 111l104 14 90 39 58-8 43 26 84 10 56 27 85-21 68 42 62 5 54-27 33 4 87-60 36 3 100-55v202H0z"/>
    <path fill="#914035" d="M960 138l-39 28-75 28-41 41-89 14-69 39h313zM0 178l49-13 54 13 14 30 52 13 61 36 62 22H0z"/>
    <path fill="#74322f" d="M960 202l-125 49-83 4-85 40h293z"/>
    <rect y="281" width="960" height="259" fill={fill(id+'sand')}/>
    <g>
      {Array.from({length: 43}, (_, i) => {
        const h = 8 + scatter(i)*38 * (1 - Math.abs(i-23)/23);
        const x = 157 + i*9;
        return <g key={i}>
          <rect x={x} y={278-h} width="20" height={h+12} fill="#a94f2f"/>
          <path d={`M${x+11} ${278-h}h9v${h}h-9z`} fill="#ffba61"/>
        </g>;
      })}
    </g>
    <path fill="#71302e" d="M252 282v-47l19-12 21 12v41zm58-2 7-83h23l5 83zm49-1 3-61h15l4 61zm87 1 2-69h13l5 69z"/>
    <path fill="#f8ae54" d="M332 197h8l5 83h-15zm40 21h5l4 61h-8zm84-7h5l5 69h-9z"/>
    <path fill="#ffd37a" d="M0 277q169-52 410 13l239 7-258 15L0 304zm960-9q-111 0-302 74l-242 25 430 9 114-40z"/>
    <path fill="#bd4d2e" d="M0 284q109-47 351 8-197-15-239 35l-112 5zm960-12Q805 292 701 363l259 27z"/>
    <path fill="#722736" d="M0 316q103-24 239 6l145 43 109 58H0z"/>
    <path fill="#eb782e" d="M0 312q170-20 263 16-115-16-263 47z"/>
    <path fill="#ffae53" d="M960 310q-116 2-257 50T360 432l12 50 588-95z"/>
    <path fill="#752b29" d="M960 310q-116 2-257 50 128-37 257-26z"/>
    <path fill="#642029" d="M0 422q167-48 344-26t395-29q112-14 221 0v173H0z"/>
    <path fill="#fda751" d="M0 410q196-46 402-9 156 33 319-7 185-48 239-32v13q-82-14-213 19-140 44-349 13-235-27-398 60z"/>
    <g fill="#361b25" className="reel-caravan">
      <path fill="none" stroke="#361b25" strokeWidth="2" d="M486 380Q533 395 575 368M610 378Q644 391 683 359M723 359Q757 370 794 338"/>
      <Camel position="translate(611 417) rotate(-5) scale(.82)"/>
      <Camel position="translate(723 397) rotate(-13) scale(.74)"/>
      <Camel position="translate(831 373) rotate(-12) scale(.68)"/>
      <path className="reel-stride" d="M478 395l-13 22h7l12-20z"/>
      <path className="reel-stride reel-stride-back" d="M480 395l9 22h6l-10-21z"/>
      <path d="M477 367q0-13 13-9l3 9-5 3 9 29-29-2 11-27z"/>
    </g>
    <path fill="#2e1a27" d="M0 448q205-67 380 0t369-9q95-28 211-24v125H0z"/>
  </>;
}

function Ocean({ id }: Palette) {
  return <>
    <defs>
      <Wash id={id+'ocean'} colours={['#c3ffec', '#29b9c6', '#08688a', '#053e5e', '#041d33']}/>
      <Wash id={id+'body'} colours={['#1f5e76', '#10364d', '#081f39']}/>
      <g id={id+'whale'}>
        <path fill="#0d3754" d="M-76 22q44 105 128 150l-5-34-52-90z"/>
        <path fill={fill(id+'body')} d="M-309-8q21-41 117-55c99-16 131-26 202-1l31 8 23-14 33 39c37 11 94 48 161 44 49-61 121-47 145-38q-58 7-86 36l-33 18q57 6 77 76-30-30-73-44l-37-27C146 35 73 80-55 87-173 96-276 70-309 13z"/>
        <path fill="#80a8ab" d="M-309 10q83 40 151 23l61 25q66 19 171-3-92 36-198 33-140-12-185-78"/>
        <path fill="none" stroke="#1f5165" strokeWidth="2.5" d="M-303 12q38 57 178 73M-287 22q41 40 185 57M-261 30q83 33 128 36m-115-30q75 18 107 17"/>
        <path fill="#a8ebde" opacity=".68" d="M-308-8q21-41 117-55c99-16 131-26 202-1-87-16-153-6-207 9-65 8-93 26-112 47"/>
        <path fill="#102a42" d="M-99 42q29 16 42 42t40 27q82 43 143 25-68-14-114-66Q-35 29-99 42"/>
        <path fill="#85b7bc" d="M-74 49q33 1 43 10 86 69 157 77-68-14-114-66Q-35 29-74 49"/>
        <circle cx="-160" cy="20" r="4.6" fill="#03172c"/><circle cx="-161" cy="19" r="1.5" fill="#ebf6d0"/>
      </g>
    </defs>
    <rect width="960" height="540" fill={fill(id+'ocean')}/>
    <path fill="#e0fffb" opacity=".2" d="M309 0 0 449 589 0zM481 0 68 540 536 0zM584 0 756 540 682 0zM520 0 413 540 618 0z"/>
    <path fill="#0f7e9c" d="M0 0v364l98-97 46-92 69-6L348 0zm960 0H642l40 68 53 13 112 164 59 2 54 73z"/>
    <path fill="#63d4d4" d="M0 0v108l62 102 82-35 69-6L348 0zm960 0H642l40 68 53 13 112 164-19-109z"/>
    <path fill="#b9fbef" d="M0 0v45l161-1 52 125-21-113L348 0zm960 0H642l40 68 53 13 51-43 84 9z"/>
    <g className="reel-shoal">
      {Array.from({length: 35}, (_,i) => <path key={i} d="M0 0q5-4 11 0l4-3v6l-4-3Q5 4 0 0" fill="#0a455f"
        transform={`translate(${180 + scatter(i)*192} ${154 + scatter(i+8)*76}) rotate(6) scale(${.3 + scatter(i+5)})`}/>)}
    </g>
    <g className="reel-whales">
      <use href={`#${id}whale`} transform="translate(482 290) rotate(-6) scale(.96)"/>
      <use href={`#${id}whale`} transform="translate(610 159) rotate(9) scale(.32)"/>
    </g>
    <g fill="#c7fff1" className="reel-bubbles">
      {Array.from({length: 94}, (_,i) => <circle key={i} r={.7+scatter(i+1)*1.9} cx={scatter(i)*960} cy={scatter(i+27)*620} opacity={scatter(i+4)*.8}/>)}
    </g>
    <path fill="#082a40" d="M0 360l44 40 54 13 84 70 166 57H0zm960-69-56 98-59 33-36 71-140 47h291z"/>
  </>;
}

/** Each instance has independent paint servers so the reel can also be embedded in a preview. */
export function StoryboardFrame({ scene }: { scene: 'coast' | 'desert' | 'ocean' }) {
  const id = useId().replace(/[^A-Za-z0-9_-]/g, '') + '-';
  const Art = { coast: Coast, desert: Desert, ocean: Ocean }[scene];
  return <svg className="reel-frame" aria-hidden="true" viewBox="0 0 960 540" preserveAspectRatio="xMidYMid slice">
    <Art id={id}/>
  </svg>;
}
