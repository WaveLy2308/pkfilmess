import requests
import json
import time
import re
from bs4 import BeautifulSoup
from datetime import datetime

# ==========================
# CONFIGURAÇÕES
# ==========================

# Token do TMDB fornecido pelo usuário
TMDB_TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJhZjhiMDMwMGM0OGUyNmE4YjRkYTliYmY1NzE1MTVjZSIsIm5iZiI6MTYyNjE0ODM2Mi4yODgsInN1YiI6IjYwZWQwZTBhMTQwYmFkMDA1ZDMzNWM5OCIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.tI7arb6-CeJzwIJ-W-7Du-LQfg6-UFmCreRRzgtVkUM"
BLOGGER_URL = "https://www.filmesrave.online"
OUTPUT_FILE = "filmes_rave_api.json"

HEADERS_TMDB = {
    "Authorization": f"Bearer {TMDB_TOKEN}",
    "Accept": "application/json"
}

# ==========================
# INTEGRAÇÃO TMDB
# ==========================

def search_tmdb_id(title):
    """Busca o ID do TMDB pelo título do filme."""
    try:
        # Limpar o título (remover emojis e textos entre parênteses se necessário)
        clean_title = re.sub(r'[\U00010000-\U0010ffff]', '', title).strip()
        # Remover textos como (Scary Movie) se o título principal estiver antes
        match = re.match(r'^(.*?)\s*\(.*\)$', clean_title)
        if match:
            clean_title = match.group(1).strip()
            
        url = f"https://api.themoviedb.org/3/search/movie?query={clean_title}&language=pt-BR"
        res = requests.get(url, headers=HEADERS_TMDB, timeout=10)
        if res.status_code == 200:
            data = res.json()
            if data.get("results"):
                return data["results"][0]["id"]
    except Exception as e:
        print(f"Erro ao buscar TMDB ID para {title}: {e}")
    return None

def get_tmdb_details(tmdb_id):
    """Obtém detalhes completos do filme no TMDB."""
    if not tmdb_id:
        return {}
    try:
        url = f"https://api.themoviedb.org/3/movie/{tmdb_id}?language=pt-BR&append_to_response=credits,videos,images"
        res = requests.get(url, headers=HEADERS_TMDB, timeout=10)
        if res.status_code == 200:
            return res.json()
    except Exception as e:
        print(f"Erro ao buscar detalhes do TMDB para ID {tmdb_id}: {e}")
    return {}

# ==========================
# SCRAPER BLOGGER (via Feed JSON)
# ==========================

def get_blogger_posts():
    """Coleta todos os posts do Blogger usando a API de feed JSON."""
    all_posts = []
    start_index = 1
    max_results = 150 # Limite por requisição
    
    print(f"=== Iniciando coleta de posts de {BLOGGER_URL} ===")
    
    while True:
        feed_url = f"{BLOGGER_URL}/feeds/posts/default?alt=json&start-index={start_index}&max-results={max_results}"
        try:
            res = requests.get(feed_url, timeout=20)
            if res.status_code != 200:
                print(f"Erro ao acessar feed: {res.status_code}")
                break
                
            data = res.json()
            entries = data.get("feed", {}).get("entry", [])
            
            if not entries:
                break
                
            for entry in entries:
                title = entry.get("title", {}).get("$t", "Sem título")
                content = entry.get("content", {}).get("$t", "")
                link = ""
                for l in entry.get("link", []):
                    if l.get("rel") == "alternate":
                        link = l.get("href")
                        break
                
                # Extrair link MP4 do conteúdo (dentro de iframe ou VideoObject)
                mp4_link = None
                # Tentar via regex no VideoObject
                mp4_match = re.search(r'"contentUrl":\s*"([^"]+\.mp4)"', content)
                if mp4_match:
                    mp4_link = mp4_match.group(1)
                else:
                    # Tentar via iframe src
                    soup = BeautifulSoup(content, "html.parser")
                    iframe = soup.find("iframe", src=True)
                    if iframe and ".mp4" in iframe["src"]:
                        mp4_link = iframe["src"]
                
                # Extrair ID TMDB da imagem se disponível ou buscar via título
                tmdb_id = None
                img_match = re.search(r'tmdb\.org/t/p/original/([^./]+)\.jpg', content)
                # Nota: O hash da imagem não é o ID, então vamos buscar pelo título
                
                all_posts.append({
                    "title": title,
                    "url": link,
                    "mp4_link": mp4_link,
                    "content_html": content
                })
                
            print(f"Coletados {len(all_posts)} posts...")
            
            if len(entries) < max_results:
                break
                
            start_index += max_results
            time.sleep(1) # Cortesia com o servidor
            
        except Exception as e:
            print(f"Erro durante o scraping: {e}")
            break
            
    return all_posts

# ==========================
# PROCESSAMENTO E INTEGRAÇÃO
# ==========================

def main():
    posts = get_blogger_posts()
    final_catalog = []
    
    print(f"\n=== Processando {len(posts)} filmes com TMDB ===")
    
    for i, post in enumerate(posts):
        print(f"[{i+1}/{len(posts)}] Processando: {post['title']}")
        
        # 1. Obter ID TMDB (pelo título)
        tmdb_id = search_tmdb_id(post['title'])
        
        # 2. Obter Detalhes do TMDB
        tmdb_data = get_tmdb_details(tmdb_id) if tmdb_id else {}
        
        # 3. Montar objeto final estilo o exemplo do usuário
        movie_entry = {
            "id": tmdb_id,
            "title": post['title'],
            "url_blogger": post['url'],
            "mp4_link": post['mp4_link'],
            "tmdb_id": tmdb_id,
            "overview": tmdb_data.get("overview"),
            "poster_path": tmdb_data.get("poster_path"),
            "backdrop_path": tmdb_data.get("backdrop_path"),
            "release_date": tmdb_data.get("release_date"),
            "vote_average": tmdb_data.get("vote_average"),
            "genres": [g["name"] for g in tmdb_data.get("genres", [])],
            "runtime": tmdb_data.get("runtime"),
            "tmdb_data": tmdb_data # Dados completos se necessário
        }
        
        final_catalog.append(movie_entry)
        
        # Salvar progresso
        with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
            json.dump(final_catalog, f, ensure_ascii=False, indent=2)
            
        time.sleep(0.2) # Evitar rate limit do TMDB
        
    print(f"\nConcluído! Catálogo salvo em {OUTPUT_FILE}")

if __name__ == "__main__":
    main()
