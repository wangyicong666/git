(() => {
const $ = id => document.getElementById(id);
const desk = $('desk'), nav = $('deskNav');
const esc = v => String(v ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const groups = {服装:'面料 颜色 尺码 版型 季节 洗涤说明',食品:'配料表 净含量 口味 保质期 储存方式 过敏原',数码:'型号 接口 兼容设备 电池容量 续航测试条件 包装清单',美妆:'成分 适用肤质 色号 容量 使用方法 功效依据'};
const pages = ['工作台','商品中心','素材中心','内容生产','内容资产','系统设置'];
const paths = [
 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2z M3 17l5-5 4 4 4-5 5 6 M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
 'M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-8 M9 15l1-4 9-9 3 3-9 9z',
 'M3 6h18v15H3z M6 3h12M9 11h6',
 'M3 7h6m4 0h8M3 17h10m4 0h4M13 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0'
];
const icon = i => `<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg>`;
const empty = (i,title,help)=>`<div class="blank"><span>${icon(i)}</span><h3>${title}</h3><p>${help}</p></div>`;
const btn = (label,action,primary=false)=>`<button class="btn ${primary?'primary':'ghost'}" data-act="${action}">${label}</button>`;
const options = (arr,v)=>arr.map(x=>`<option ${x===v?'selected':''}>${esc(x)}</option>`).join('');
const field = (label,key,value='',wide=false)=>`<label class="field ${wide?'full':''}">${label}${wide?`<textarea name="${key}" rows="3">${esc(value)}</textarea>`:`<input name="${key}" value="${esc(value)}" ${key==='name'?'required':''}>`}</label>`;
let items=[],photos=[],page=0,active=0,version=0;
const related = id=>photos.filter(p=>p.product===id);
const product = id=>items.find(x=>x.id===id);
async function api(path,body,headers={'Content-Type':'application/json'}) {
  const res=await fetch('/api/'+path,body?{method:'POST',headers,body}:{cache:'no-store'});
  const data=await res.json().catch(()=>null);
  if(!res.ok || !data) throw Error(data?.error || '无法读取本地服务，请检查新版服务是否启动');
  return data;
}
const save = obj=>api('catalog',JSON.stringify(obj));
const failure = e=>alert(e.message);
const thumb = p=>`<img loading="lazy" src="/api/photo/${p.id}?thumb" alt="${esc(p.name)}">`;
function cards(list) {
  return list.map(x=>{
    const pics=related(x.id);
    return `<article>${pics.length?thumb(pics.find(p=>p.kind==="主图") || pics[0]):!x.archived?`<button class="placeholder coverUpload" data-act="cover:${x.id}">${icon(2)}上传主图</button>`:`<div class="placeholder">${esc(x.category)}</div>`}
      <small>CP${String(x.id).padStart(4,'0')} · ${esc(x.category)} · ${pics.length} 张图片</small>
      <h3>${esc(x.name)}</h3><p>${esc(x.brand)} ${esc(x.sku)}</p>
      <footer>${btn('查看 / 编辑','edit:'+x.id)}${x.archived?btn('恢复','archive:'+x.id):btn('开始创作','start:'+x.id,true)}</footer></article>`;
  }).join('') || empty(1,items.length?'没有匹配的商品':'还没有商品',items.length?'试试其他关键词或分类':'新建商品后，就能上传实拍图并开始创作。');
}
function gallery(list) {
  return list.map(p=>`<article><button class="pic" data-act="photo:${p.id}">${thumb(p)}</button>
    <small>${esc(product(p.product)?.name)} · ${esc(p.kind)}</small><h3>${esc(p.name)}</h3>
    <p>${esc([p.sku,p.tags].filter(Boolean).join(' · '))}</p>${btn('查看原图 / 编辑标签','photo:'+p.id)}</article>`).join('') || empty(2,'暂无匹配图片','选择商品后可批量上传实拍图。');
}
function uploadBox() {
  return '<label class="btn primary">批量上传图片<input hidden type="file" id="files" multiple accept="image/jpeg,image/png,image/webp"></label><small id="progress">JPG / PNG / WebP · 每张最多 20 MB</small>';
}
function bindUpload(getId) {
  const input=$('files');
  if(!input)return;
  input.onchange=async()=>{
    const id=getId(), files=Array.from(input.files), errors=[];
    if(!id){input.value='';return alert('请先选择商品');}
    const progress=$('progress'), current=version;
    input.disabled=true;
    let duplicates=0,done=0;
    for(const file of files){
      progress.textContent=`正在上传 ${++done} / ${files.length}`;
      try{
        if(file.size>20*1024*1024)throw Error('超过 20 MB');
        const r=await api('upload',file,{'Product':String(id),'File-Name':encodeURIComponent(file.name)});
        if(r.duplicate)duplicates++;
      }catch(e){errors.push(file.name+'：'+e.message);}
    }
    if(errors.length || duplicates)alert(['跳过重复图片 '+duplicates+' 张',...errors].join('\n'));
    if(current!==version)return;
    try{
      photos=(await api('catalog')).photos;
      if(current!==version)return;
      if(page===2)filter();else $('grid').innerHTML=gallery(related(id));
      progress.textContent=`新增 ${done-duplicates-errors.length} 张 · 已保存`;
    }catch(e){failure(e);}
    input.disabled=false;input.value='';
  };
}
function filter(){
  const q=$('search').value.trim().toLowerCase();
  const match=x=>JSON.stringify(x).toLowerCase().includes(q);
  if(page===1){
    $('grid').innerHTML=cards(items.filter(x=>!!x.archived===$('archived').checked && (!$('group').selectedIndex||x.category===$('group').value) && (match(x)||('cp'+String(x.id).padStart(4,'0')).includes(q))));
  }else{
    active=Number($('target').value);
    $('grid').innerHTML=gallery(photos.filter(p=>(!active||p.product===active) && !product(p.product)?.archived && (match(p)||match(product(p.product)))));
    $('files').disabled=!active;
  }
}
function editor(x){
  active=x.id||0;
  desk.innerHTML=`<header><h1>${active?'编辑商品':'新建商品'}</h1>${btn('返回商品中心','go:1')}</header>
  <form id="record" class="form-grid panel"><h2 class="full">基本信息</h2>
  ${field('商品名称 *','name',x.name)}<label class="field">品类<select id="category" name="category">${options(Object.keys(groups),x.category)}</select></label>
  ${[['品牌','brand'],['型号 / SKU','sku'],['价格（含单位）','price'],['目标人群','audience'],['使用场景','scene'],['核心卖点','highlight'],['商品介绍','description',true],['表达限制','limits',true]].map(([l,k,w])=>field(l,k,x[k],w)).join('')}
  <h2 class="full">品类属性</h2><div class="full" id="attrs"></div>
  <footer class="full"><button class="btn primary">保存商品</button></footer></form>
  ${active?`<header><h2>关联素材</h2>${x.archived?'已归档':uploadBox()}</header><div class="tiles" id="grid">${gallery(related(active))}</div>
  <footer>${btn(x.archived?'恢复商品':'归档商品','archive:'+active)}</footer>`:'<p>保存后即可批量上传商品图片。</p>'}`;
  const attrs=$('attrs'),cat=$('category');
  cat.onchange=()=>attrs.innerHTML=groups[cat.value].split(' ').map(k=>field(k,k,x.attrs?.[k])).join('');
  cat.onchange();
  $('record').onsubmit=async e=>{
    e.preventDefault();
    const info=Object.fromEntries(new FormData(e.target));info.attrs={};
    for(const k of groups[info.category].split(' ')){info.attrs[k]=info[k];delete info[k];}
    try{
      const result=await save({info,id:x.id,revision:x.revision});
      await show(1,result.id);
      $('record').insertAdjacentHTML('beforebegin','<p class="saved">已保存 · 可在下方上传图片，或返回商品中心开始创作。</p>');
    }catch(err){failure(err);}
  };
  bindUpload(()=>x.id);
}
function preview(p){
  const d=document.createElement('dialog');
  d.className='modal photoView';
  d.innerHTML=`<form class="modal-card"><h2>${esc(p.name)}</h2><a href="/api/photo/${p.id}" target="_blank">打开原图 ↗</a>
  <img src="/api/photo/${p.id}" alt="原图预览">
  ${field('图片分类','kind',p.kind)}${field('对应 SKU / 色号','sku',p.sku)}${field('场景与标签','tags',p.tags)}
  <menu><button type="button" class="btn ghost">取消</button><button class="btn primary">保存标签</button></menu></form>`;
  document.body.append(d);d.onclose=()=>d.remove();
  d.querySelector('button').onclick=()=>d.close();
  d.querySelector('form').onsubmit=async e=>{
    e.preventDefault();
    const values=Object.fromEntries(new FormData(e.target));
    try{await save({action:'tag',id:p.id,...values});Object.assign(p,values);d.close();
      if(page===2)filter();else $('grid').innerHTML=gallery(related(active));
    }catch(err){failure(err);}
  };d.showModal();
}
async function show(index,edit=null){
  const request=++version;
  page=index;
  nav.innerHTML='<strong><i>图</i>图文工作台</strong>'+pages.map((label,i)=>`<button data-act="go:${i}" class="${i===page?'current':''}">${icon(i)}${label}</button>`).join('');
  $('writer').hidden=index!==3;desk.hidden=index===3;
  window.scrollTo(0,0);
  if(index===3)return;
  desk.innerHTML='<p>正在读取工作台…</p>';
  const data=await api('catalog');
  if(request!==version)return;
  items=data.items;photos=data.photos;
  const live=items.filter(x=>!x.archived);
  if(edit!==null)return editor(product(edit)||{});
  const heading=`<header><h1>${pages[index]}</h1>${index<2?btn('＋ 新建商品','new',true):''}</header>`;
  if(index===0 || index===4){
    const projects=await writerBridge.list();
    if(request!==version)return;
    desk.innerHTML=heading+(index===0?`<section class="summary">${[['在用商品',live.length,1],['入库图片',photos.length,2],['创作项目',projects.length,4]].map(([l,n,i])=>`<button data-act="go:${i}"><span>${icon(i)}</span><div>${l}<b>${n}</b></div></button>`).join('')}</section>
     <header><h2>最近入库</h2>${btn('全部商品 →','go:1')}</header>
     <div class="tiles">${cards(live.slice(0,4))}</div>
     <header><h2>最近创作</h2>${btn('内容资产 →','go:4')}</header>
     ${projects.slice(0,3).map((x,i)=>`<button class="projectRow" data-act="open:${i}">${icon(3)}${esc(x.title)}<small>${esc((x.updatedAt||'').slice(0,10))}　→</small></button>`).join('')}`:
     `<p>点击项目进入内容生产，查看进度或回顾已确认的节点。</p>${projects.map((x,i)=>`<button class="projectRow" data-act="open:${i}">${esc(x.title)}<small>${esc((x.updatedAt||'').slice(0,10))}　→</small></button>`).join('')||'暂无项目'}`);
    desk.querySelectorAll('.projectRow').forEach((b,i)=>b.onclick=async()=>{
      try{await writerBridge.open(projects[i]);await show(3);}catch(e){failure(e);}
    });
    return;
  }
  if(index===5){
    const h=await api('health');
    if(request!==version)return;
    desk.innerHTML=heading+`<section class="panel"><h2>账号与模型</h2><p>文字模型 · ${esc(h.model)}　${h.configured?'已配置':'未配置'}（在 .env 修改后重启）</p>
    ${btn('管理创作账号','account')}<h2>素材存储</h2><p>本机共享库 · company-library<br>本机所有使用者共享商品与素材。图片仅保存在本机，创作时提交的商品文字会发送至文字模型。</p></section>`;
    return;
  }
  desk.innerHTML=heading+`<section class="tools"><input id="search" placeholder="${index===1?'搜索商品、品牌、编号':'搜索文件名、分类、标签'}">
  ${index===1?`<select id="group">${options(['全部品类',...Object.keys(groups)])}</select><label><input type="checkbox" id="archived"> 查看归档</label>`:
  `<select id="target"><option value="">选择商品后可上传</option>${live.map(x=>`<option value="${x.id}" ${x.id===active?'selected':''}>${esc(x.name)} · #${x.id}</option>`).join('')}</select>${uploadBox()}`}</section><div class="tiles" id="grid"></div>`;
  desk.querySelector('.tools').oninput=e=>{if(e.target.id!=='files')filter();};
  filter();
  if(index===2)bindUpload(()=>Number($('target').value));
}
async function handle(e){
  const key=e.target.closest('[data-act]')?.dataset.act;
  if(!key)return;
  const [action,value]=key.split(':'),id=Number(value);
  if(action==='go')return show(id);
  if(action==='cover'){
    const picker=document.createElement('input');
    picker.type='file';
    picker.accept='image/jpeg,image/png,image/webp';
    const card=e.target.closest('button'), current=version;
    picker.onchange=async()=>{
      const file=picker.files[0];
      if(!file)return;
      if(file.size>20*1024*1024)return alert('单张图片不能超过 20 MB');
      card.disabled=true;
      try{
        await api('upload',file,{'Product':String(id),'File-Name':encodeURIComponent(file.name)});
        const data=await api('catalog');
        if(current!==version)return;
        photos=data.photos;
        if(page===1)filter();else await show(0);
      }catch(err){failure(err);}finally{card.disabled=false;}
    };
    picker.click();
    return;
  }
  if(action==='new')return show(1,0);
  if(action==='edit')return show(1,id);
  if(action==='photo')return preview(photos.find(p=>p.id===id));
  if(action==='account')return $('btnAuth').click();
  if(action==='start'){writerBridge.start(product(id));return show(3);}
  if(action==='archive'){
    const archived=!product(id).archived;
    if(archived&&!confirm('归档后隐藏此商品及关联图片，可在“查看归档”中恢复。'))return;
    await save({action,id,archived});return show(1);
  }
}
for(const el of [desk,nav])el.onclick=e=>handle(e).catch(failure);
show(0).catch(e=>{desk.textContent=e.message+'。可继续使用原有内容生产。'; writer.hidden=false;});
})();



document.addEventListener('click', event => {
  const menu = document.querySelector('.more');
  if (menu && !event.target.closest('.more summary')) menu.open = false;
});
