import os
import json
import time
import requests
import re
from bs4 import BeautifulSoup
from flask import Flask, jsonify, request
from blogger_scraper import search_tmdb_id, get_tmdb_details, BLOGGER_URL, OUTPUT_FILE, HEADERS_TMDB

app = Flask(__name__)

# ==========================
# LÓGICA DE SINCRONIZAÇÃO
# ==========================

def sync_new_posts():
    """Verifica o feed do Blogger e adiciona novos filmes ao catálogo JSON."""
    try:
        # Carregar catálogo existente
        if os.path.exists(OUTPUT_FILE):
            with open(OUTPUT_FILE, "r", encoding="utf-8") as f:
                catalog = json.load(f)
        else:
            catalog = []

        existing_urls = {item["url_blogger"] for item in catalog if "url_blogger" in item}
        
        # Pegar os posts mais recentes (top 20)
        feed_url = f"{BLOGGER_URL}/feeds/posts/default?alt=json&max-results=20"
        res = requests.get(feed_url, timeout=20)
        if res.status_code != 200:
            return {"error": "Falha ao acessar feed do Blogger"}

        data = res.json()
        entries = data.get("feed", {}).get("entry", [])
        
        new_items_added = 0
        
        for entry in entries:
            link = ""
            for l in entry.get("link", []):
                if l.get("rel") == "alternate":
                    link = l.get("href")
                    break
            
            if link in existing_urls:
                continue # Já existe no catálogo

            title = entry.get("title", {}).get("$t", "Sem título")
            content = entry.get("content", {}).get("$t", "")
            
            # Extrair link MP4
            mp4_link = None
            mp4_match = re.search(r'"contentUrl":\s*"([^"]+\.mp4)"', content)
            if mp4_match:
                mp4_link = mp4_match.group(1)
            else:
                soup = BeautifulSoup(content, "html.parser")
                iframe = soup.find("iframe", src=True)
                if iframe and ".mp4" in iframe["src"]:
                    mp4_link = iframe["src"]

            # Processar TMDB
            tmdb_id = search_tmdb_id(title)
            tmdb_data = get_tmdb_details(tmdb_id) if tmdb_id else {}
            
            movie_entry = {
                "id": tmdb_id,
                "title": title,
                "url_blogger": link,
                "mp4_link": mp4_link,
                "tmdb_id": tmdb_id,
                "overview": tmdb_data.get("overview"),
                "poster_path": tmdb_data.get("poster_path"),
                "backdrop_path": tmdb_data.get("backdrop_path"),
                "release_date": tmdb_data.get("release_date"),
                "vote_average": tmdb_data.get("vote_average"),
                "genres": [g["name"] for g in tmdb_data.get("genres", [])],
                "runtime": tmdb_data.get("runtime"),
                "added_at": time.strftime("%Y-%m-%d %H:%M:%S")
            }
            
            catalog.insert(0, movie_entry) # Adicionar no topo
            new_items_added += 1

        if new_items_added > 0:
            with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
                json.dump(catalog, f, ensure_ascii=False, indent=2)
        
        return {"status": "success", "new_items": new_items_added, "total": len(catalog)}

    except Exception as e:
        return {"error": str(e)}

# ==========================
# ROTAS DA API
# ==========================

@app.route('/api/catalog', methods=['GET'])
def get_catalog():
    """Retorna o catálogo completo em JSON."""
    if os.path.exists(OUTPUT_FILE):
        with open(OUTPUT_FILE, "r", encoding="utf-8") as f:
            return jsonify(json.load(f))
    return jsonify([])

@app.route('/api/sync', methods=['POST', 'GET'])
def trigger_sync():
    """Aciona a sincronização manualmente ou via webhook."""
    result = sync_new_posts()
    return jsonify(result)

if __name__ == '__main__':
    # Inicializar catálogo se não existir
    if not os.path.exists(OUTPUT_FILE):
        print("Aviso: Catálogo base não encontrado. Rode o scraper primeiro ou use /api/sync.")
    
    app.run(host='0.0.0.0', port=5000)
