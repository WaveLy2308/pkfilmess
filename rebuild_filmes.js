import fs from 'fs';

async function rebuild() {
  const repo = 'WaveLy2308/api_pobreflix_filmes';
  console.log('Fetching repo contents...');
  const res = await fetch(`https://api.github.com/repos/${repo}/contents`);
  const items = await res.json();
  console.log(`Found ${items.length} items in root.`);

  const jsonFiles = items.filter(x => x.name.endsWith('.json') && x.name !== 'filmes.json');
  console.log(`Found ${jsonFiles.length} individual .json files.`);

  // Also fetch existing filmes.json if present
  let filmesJsonItems = [];
  try {
    const fRes = await fetch(`https://raw.githubusercontent.com/${repo}/refs/heads/main/filmes.json`);
    if (fRes.ok) {
      const fTxt = await fRes.text();
      filmesJsonItems = JSON.parse(fTxt.replace(/^\uFEFF/, '').trim());
    }
  } catch(e) { console.warn('No filmes.json:', e); }

  console.log(`filmes.json has ${filmesJsonItems.length} items.`);

  // Create a map by ID
  const map = new Map();
  filmesJsonItems.forEach(item => {
    if (item && item.id) {
      map.set(String(item.id), item);
    }
  });

  // Fetch individual files in batches of 100
  const batchSize = 100;
  for (let i = 0; i < jsonFiles.length; i += batchSize) {
    const batch = jsonFiles.slice(i, i + batchSize);
    console.log(`Fetching batch ${i + 1} to ${Math.min(i + batchSize, jsonFiles.length)}...`);
    
    await Promise.all(batch.map(async (file) => {
      const cleanId = file.name.replace('.json', '');
      if (map.has(cleanId)) return; // Already in map

      try {
        const rawRes = await fetch(file.download_url);
        const text = await rawRes.text();
        const trimmed = text.replace(/^\uFEFF/, '').trim();

        if (trimmed.startsWith('{') && !trimmed.includes('<html')) {
          const obj = JSON.parse(trimmed);
          if (obj && (obj.nome || obj.player || obj.url)) {
            map.set(String(obj.id || cleanId), obj);
            return;
          }
        }

        // Check if RAVE HTML
        const match = text.match(/<script type="application\/ld\+json">\s*(\{[\s\S]*?\})\s*<\/script>/i);
        if (match) {
          const ld = JSON.parse(match[1]);
          const obj = {
            id: cleanId,
            nome: (ld.name || '').replace(/ - 🕸️ PK/g, '').trim(),
            capa: ld.thumbnailUrl ? (Array.isArray(ld.thumbnailUrl) ? ld.thumbnailUrl[0] : ld.thumbnailUrl) : '',
            player: ld.contentUrl || ld.embedUrl || '',
            categoria: 'Geral',
            idade: 'L',
            rave: text
          };
          map.set(cleanId, obj);
        }
      } catch(e) {
        // Ignore error
      }
    }));
  }

  const allMovies = Array.from(map.values());
  console.log(`Total merged movies: ${allMovies.length}`);
  fs.writeFileSync('filmes_rebuilt.json', JSON.stringify(allMovies, null, 2));
  console.log('Saved to filmes_rebuilt.json successfully!');
}

rebuild();
