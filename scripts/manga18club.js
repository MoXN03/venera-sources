// Manga18.Club — VeneraNext 漫画源
//
// 站点没有公开文档的 JSON API：内容页（列表/详情/章节）是 HTML 服务端渲染；
// 另外找到两个 JSON 接口：GET /search?search=xxx（搜索自动补全，最多 10 条）
// 和 /api/comments?post_id=…&post_type=manga_all&page=…&sort=newest（评论，只读接入）。
//
// v1.1.1：章节 key 统一加 "ep_" 前缀，修复部分章节链接是纯数字 id（如 …/28）时，
// JS 对象把数字键排到前面导致的章节乱序。loadEp 里剥掉前缀。
//
// v1.1.0：新增账号登录（POST /checkLogin + WebView 登录入口）、CSRF 表单处理与收藏
// （POST /item_bookmark、/item_unbookmark，GET /bookmarks 列表）。
//
// Cloudflare：站点受 Cloudflare 挑战保护。VeneraNext 自带 CloudflareInterceptor，
// 遇到 403 挑战会转成 CloudflareException；在错误页点「验证」用内置 WebView 通过后，
// 应用会自动保存 cf_clearance Cookie 与 UA 并重试（图片请求也走同一套 Cookie/拦截器）。
// 因此这里不要吞掉网络异常，让 CloudflareException 正常传到 UI。

class Manga18Club extends ComicSource {
    name = "Manga18.Club"
    key = "manga18club"
    version = "1.1.1"
    minAppVersion = "1.17.0"
    url = ""

    static baseUrl = "https://manga18.club"

    _headers() {
        return {
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
            "Referer": "https://manga18.club/",
        }
    }

    // 不 catch 网络异常：Cloudflare 挑战时会把 CloudflareException 抛给 VeneraNext 的验证流程
    async _get(path) {
        const res = await Network.get(`${Manga18Club.baseUrl}${path}`, this._headers())
        if (res.status !== 200) {
            throw new Error(`请求失败 (HTTP ${res.status}): ${path}`)
        }
        return res.body
    }

    async _getJson(path) {
        const res = await Network.get(`${Manga18Club.baseUrl}${path}`, {
            ...this._headers(),
            "Accept": "application/json, text/plain, */*",
        })
        if (res.status !== 200) {
            throw new Error(`请求失败 (HTTP ${res.status}): ${path}`)
        }
        try {
            return JSON.parse(res.body)
        } catch (e) {
            throw new Error("接口返回了无法解析的数据")
        }
    }

    _csrfFromHtml(html) {
        const s = String(html || "")
        let m = s.match(/<meta[^>]+name=["']csrf_test_name["'][^>]*content=["']([^"']+)["']/i)
        if (m) return m[1]
        m = s.match(/name=["']csrf_test_name["'][^>]*value=["']([^"']+)["']/i)
        return m ? m[1] : ""
    }

    _isLoginPage(html) {
        const s = String(html || "")
        return s.indexOf('action="https://manga18.club/checkLogin"') !== -1 ||
            /<title>[^<]*-\s*Login<\/title>/i.test(s)
    }

    /**
     * 带 CSRF 的 POST：先 GET 一个页面（默认详情页）拿当前 csrf_test_name，再以表单提交
     */
    async _postForm(path, fields, refererPath, ajax) {
        const ref = refererPath || "/"
        const pageHtml = await this._get(ref)
        const token = this._csrfFromHtml(pageHtml)

        const parts = []
        for (const k in fields) {
            parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(fields[k])}`)
        }
        if (token) parts.push(`csrf_test_name=${encodeURIComponent(token)}`)

        const headers = {
            ...this._headers(),
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "Referer": `${Manga18Club.baseUrl}${ref}`,
            "Origin": Manga18Club.baseUrl,
            "Accept": "text/html,application/xhtml+xml,application/json,*/*;q=0.8",
        }
        if (ajax) headers["X-Requested-With"] = "XMLHttpRequest"
        return await Network.post(`${Manga18Club.baseUrl}${path}`, headers, parts.join("&"))
    }

    /**
     * 收藏接口需要数字 manga_id（详情页 var _mangaId = 3896; 或评论区的 data-post-id）
     */
    async _numericId(slug) {
        const html = await this._get(`/manhwa/${encodeURIComponent(slug)}`)
        const m = String(html).match(/var\s+_mangaId\s*=\s*(\d+)/) ||
            String(html).match(/data-post-id=["']?(\d+)/)
        return m ? m[1] : ""
    }

    _idFromHref(href) {
        let s = String(href || "").split("#")[0].split("?")[0].replace(/\/+$/, "")
        const i = s.lastIndexOf("/")
        return i >= 0 ? s.substring(i + 1) : s
    }

    _maxPage(doc) {
        let max = 1
        for (const a of doc.querySelectorAll(".pagination a")) {
            const n = parseInt((a.text || "").trim(), 10)
            if (!isNaN(n) && n > max) max = n
            const href = a.attributes.href || ""
            const m = href.match(/\/(\d+)(?:[\/?#]|$)/)
            if (m) {
                const hn = parseInt(m[1], 10)
                if (hn > max) max = hn
            }
            const q = href.match(/[?&]page=(\d+)/)
            if (q) {
                const qn = parseInt(q[1], 10)
                if (qn > max) max = qn
            }
        }
        return max
    }

    /**
     * 解析列表页（/list-manga、/manga-list、搜索页 都是同一套 div.story_item 结构）
     */
    _parseList(html) {
        const doc = new HtmlDocument(html)
        try {
            const comics = []
            const seen = {}
            for (const el of doc.querySelectorAll("div.story_item")) {
                const link = el.querySelector("div.mg_name a") || el.querySelector("a")
                if (!link) continue
                const slug = this._idFromHref(link.attributes.href || "")
                if (!slug || seen[slug]) continue
                seen[slug] = true

                const img = el.querySelector("img")
                let cover = ""
                if (img) cover = img.attributes.src || img.attributes["data-src"] || ""

                comics.push(new Comic({
                    id: slug,
                    title: (link.text || "").trim(),
                    cover: cover,
                }))
            }
            return { comics: comics, maxPage: this._maxPage(doc) }
        } finally {
            doc.dispose()
        }
    }

    /**
     * 从列表页侧栏 div.grid_cate 读取标签名 → slug 映射
     */
    _tagMapFromHtml(html) {
        const doc = new HtmlDocument(html)
        try {
            const map = {}
            for (const a of doc.querySelectorAll("div.grid_cate li a")) {
                const name = (a.text || "").trim()
                const slug = this._idFromHref(a.attributes.href || "")
                if (name && slug) map[name] = slug
            }
            return map
        } finally {
            doc.dispose()
        }
    }

    // ---------- 账号 ----------

    account = {
        // 登录页 /login 带 Google reCAPTCHA：直接 POST /checkLogin 可能被验证码拦下。
        // 因此同时提供账号密码登录和「网页登录」(loginWithWebview，内置 WebView 里可正常过验证码)。
        login: async (account, pwd) => {
            const html = await this._get("/login")
            const token = this._csrfFromHtml(html)
            const body = [
                `username=${encodeURIComponent(account)}`,
                `password=${encodeURIComponent(pwd)}`,
                "remember_me=1",
                `csrf_test_name=${encodeURIComponent(token)}`,
            ].join("&")

            const res = await Network.post(
                `${Manga18Club.baseUrl}/checkLogin`,
                {
                    ...this._headers(),
                    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                    "Referer": `${Manga18Club.baseUrl}/login`,
                    "Origin": Manga18Club.baseUrl,
                    "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
                },
                body
            )

            if (res.status !== 200 || this._isLoginPage(res.body)) {
                throw new Error("登录失败：账号或密码错误，或需要输入验证码（请改用「网页登录」）")
            }
            return "ok"
        },

        loginWithWebview: {
            url: "https://manga18.club/login",
            checkStatus: (url, title) => {
                const u = String(url || "")
                const t = String(title || "")
                if (!/manga18\.club/i.test(u)) return false
                if (/\/login/i.test(u)) return false
                if (/just a moment|请稍候|请稍等|security verification/i.test(t)) return false
                return true
            },
        },

        logout: async () => {
            try {
                await Network.get(`${Manga18Club.baseUrl}/logout`, this._headers())
            } catch (e) { }
        },

        registerWebsite: "https://manga18.club/register",
    }

    // ---------- 收藏 ----------

    favorites = {
        multiFolder: false,
        addOrDelFavorite: async (comicId, folderId, isAdding) => {
            const numericId = await this._numericId(comicId)
            if (!numericId) throw new Error("无法获取漫画编号")

            const res = await this._postForm(
                isAdding ? "/item_bookmark" : "/item_unbookmark",
                { manga_id: numericId },
                `/manhwa/${encodeURIComponent(comicId)}`,
                true
            )

            const text = String(res.body || "").trim()
            if (res.status === 200 && text === "1") return "ok"
            if (text === "0") throw new Error("请先登录 Manga18.Club（在账号页用「网页登录」）")
            throw new Error(`收藏操作失败 (HTTP ${res.status})`)
        },

        loadComics: async (page, folder) => {
            const html = await this._get(page > 1 ? `/bookmarks?page=${page}` : "/bookmarks")
            if (this._isLoginPage(html)) {
                throw new Error("请先登录 Manga18.Club（在账号页用「网页登录」）")
            }
            return this._parseList(html)
        },
    }

    // ---------- 探索 ----------

    explore = [
        {
            title: "最新更新",
            type: "multiPageComicList",
            load: async (page) => {
                return this._parseList(await this._get(`/list-manga/${page}`))
            },
        },
        {
            title: "最多浏览",
            type: "multiPageComicList",
            load: async (page) => {
                return this._parseList(await this._get(`/list-manga/${page}?order_by=views`))
            },
        },
    ]

    // ---------- 分类 ----------

    category = {
        title: "Manga18.Club",
        parts: [
            {
                name: "浏览",
                type: "fixed",
                categories: ["最新更新", "最多浏览", "按标签"],
                itemType: "category",
                categoryParams: ["latest", "views", "tags"],
            },
        ],
        enableRankingPage: false,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const p = param || "latest"

            if (p === "tags") {
                const tagSlug = options && options[0]
                if (!tagSlug) return { comics: [], maxPage: 1 }
                const sort = (options && options[1]) || "latest"
                let path = `/manga-list/${encodeURIComponent(tagSlug)}/${page}`
                if (sort && sort !== "latest") path += `?order_by=${encodeURIComponent(sort)}`
                return this._parseList(await this._get(path))
            }

            // 详情页点 Categories 标签进来：param = "tag:标签名"，需要先查出 slug
            if (p.indexOf("tag:") === 0) {
                const tagName = p.substring(4)
                const map = this._tagMapFromHtml(await this._get("/list-manga/1"))
                const slug = map[tagName] || ""
                if (!slug) return { comics: [], maxPage: 1 }
                return this._parseList(await this._get(`/manga-list/${encodeURIComponent(slug)}/${page}`))
            }

            if (p === "views") {
                return this._parseList(await this._get(`/list-manga/${page}?order_by=views`))
            }

            return this._parseList(await this._get(`/list-manga/${page}`))
        },

        optionLoader: async (category, param) => {
            if ((param || "") === "tags") {
                const map = this._tagMapFromHtml(await this._get("/list-manga/1"))
                const opts = []
                for (const name in map) {
                    opts.push(`${map[name]}-${name}`)
                }
                return [
                    { label: "标签", options: opts },
                    {
                        label: "排序",
                        options: [
                            "latest-最新",
                            "views-最多浏览",
                            "name-A-Z",
                        ],
                    },
                ]
            }
            return []
        },
    }

    // ---------- 搜索 ----------

    search = {
        load: async (keyword, options, page) => {
            const kw = String(keyword || "").trim()
            if (!kw) return { comics: [], maxPage: 1 }
            return this._parseList(
                await this._get(`/list-manga/${page}?search=${encodeURIComponent(kw)}`)
            )
        },
    }

    // ---------- 评论 ----------

    _parseComment(c) {
        let content = String(c.comment || "")
        content = content
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/\r?\n/g, "<br>")

        let avatar = c.avatar ? String(c.avatar) : ""
        if (avatar && avatar.startsWith("/")) avatar = Manga18Club.baseUrl + avatar

        return new Comment({
            userName: c.username || "",
            avatar: avatar || undefined,
            content: content,
            time: c.created_at || undefined,
            id: c.id != null ? String(c.id) : undefined,
            score: typeof c.likes === "number" ? c.likes : 0,
        })
    }

    // ---------- 单本漫画 ----------

    _toDate(ddmmyyyy) {
        const m = String(ddmmyyyy || "").trim().match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/)
        if (!m) return ""
        const pad = (s) => (s.length < 2 ? "0" + s : s)
        return `${m[3]}-${pad(m[2])}-${pad(m[1])}`
    }

    _extractImages(html) {
        const images = []

        // 章节页脚本：var slides_p_path = ["<base64 图片 URL>", ...];
        const m = String(html).match(/slides_p_path\s*=\s*\[([\s\S]*?)\]/)
        if (m) {
            for (let part of m[1].split(",")) {
                part = part.trim().replace(/^["']|["']$/g, "")
                if (!part) continue
                try {
                    let url = String(Convert.decodeUtf8(Convert.decodeBase64(part)) || "").trim()
                    if (!url) continue
                    if (url.startsWith("/")) url = Manga18Club.baseUrl + url
                    images.push(url)
                } catch (e) { }
            }
        }
        if (images.length > 0) return images

        // 兜底：直接读渲染后的 <img class="image-chapter">
        const doc = new HtmlDocument(html)
        try {
            for (const img of doc.querySelectorAll("img.image-chapter")) {
                const src = img.attributes.src || ""
                if (src) images.push(src.startsWith("/") ? Manga18Club.baseUrl + src : src)
            }
        } finally {
            doc.dispose()
        }
        return images
    }

    comic = {
        loadInfo: async (id) => {
            const slug = String(id || "").trim()
            const html = await this._get(`/manhwa/${encodeURIComponent(slug)}`)
            const doc = new HtmlDocument(html)
            try {
                const titleEl = doc.querySelector("div.detail_name h1") || doc.querySelector("h1")
                const title = titleEl ? (titleEl.text || "").trim() : slug

                const avatarImg = doc.querySelector("div.detail_avatar img")
                const cover = avatarImg ? (avatarImg.attributes.src || "") : ""

                const descEl = doc.querySelector("div.detail_reviewContent")
                const description = descEl ? (descEl.text || "").trim() : ""

                let author = ""
                let artist = ""
                let status = ""
                let altName = ""
                let views = ""
                const genres = []

                for (const item of doc.querySelectorAll("div.detail_listInfo div.item")) {
                    const labelEl = item.querySelector("div.info_label")
                    const valueEl = item.querySelector("div.info_value")
                    if (!labelEl || !valueEl) continue
                    const label = (labelEl.text || "").trim().toLowerCase()
                    const value = (valueEl.text || "").trim()

                    if (label.indexOf("author") === 0) author = value
                    else if (label.indexOf("artist") === 0) artist = value
                    else if (label.indexOf("status") === 0) status = value
                    else if (label.indexOf("other name") === 0) altName = value
                    else if (label.indexOf("views") === 0) views = value
                    else if (label.indexOf("categories") === 0) {
                        for (const a of valueEl.querySelectorAll("a")) {
                            const g = (a.text || "").trim()
                            if (g) genres.push(g)
                        }
                    }
                }
                if (author.toLowerCase() === "updating") author = ""
                if (artist.toLowerCase() === "updating") artist = ""

                // 章节（页面是新章节在前，VeneraNext 需要从旧到新）
                const epList = []
                for (const item of doc.querySelectorAll("div.chapter_box .item")) {
                    const a = item.querySelector("a.chapter_num") || item.querySelector("a")
                    if (!a) continue
                    const epId = this._idFromHref(a.attributes.href || "")
                    if (!epId) continue
                    const name = (a.text || "").trim()
                    const p = item.querySelector("p")
                    const date = p ? (p.text || "").trim() : ""
                    epList.push({ id: epId, name: name || epId, date: date })
                }
                epList.reverse()
                const chapters = {}
                for (const ep of epList) chapters["ep_" + ep.id] = ep.name

                const latestDate = epList.length > 0 ? epList[epList.length - 1].date : ""

                // 评论用的数字 post_id
                let postId = ""
                const cmt = doc.querySelector("div.cmt-section")
                if (cmt) postId = cmt.attributes["data-post-id"] || ""

                const tags = {}
                if (author) tags["Author"] = [author]
                if (artist && artist !== author) tags["Artist"] = [artist]
                if (genres.length > 0) tags["Categories"] = genres
                if (status) tags["Status"] = [status]
                if (altName) tags["Other name"] = [altName]
                if (views) tags["Views"] = [views]
                tags["编号"] = [slug]

                return new ComicDetails({
                    title: title,
                    cover: cover,
                    description: description,
                    tags: tags,
                    chapters: chapters,
                    subId: postId || undefined,
                    updateTime: this._toDate(latestDate),
                    url: `${Manga18Club.baseUrl}/manhwa/${encodeURIComponent(slug)}`,
                })
            } finally {
                doc.dispose()
            }
        },

        loadEp: async (comicId, epId) => {
            const slug = String(comicId || "").trim()
            let ep = String(epId || "").trim()
            if (ep.startsWith("ep_")) ep = ep.substring(3)
            const html = await this._get(
                `/manhwa/${encodeURIComponent(slug)}/${encodeURIComponent(ep)}`
            )
            return { images: this._extractImages(html) }
        },

        onImageLoad: (url, comicId, epId) => {
            return {
                url: url,
                headers: { "Referer": "https://manga18.club/" },
            }
        },

        onThumbnailLoad: (url) => {
            return {
                url: url,
                headers: { "Referer": "https://manga18.club/" },
            }
        },

        loadComments: async (comicId, subId, page, replyTo) => {
            if (!subId) return { comments: [], maxPage: 1 }
            const data = await this._getJson(
                `/api/comments?post_id=${encodeURIComponent(subId)}&post_type=manga_all&page=${page}&sort=newest`
            )
            if (!data || data.status !== "ok") {
                return { comments: [], maxPage: 1 }
            }
            const list = (data.comments || []).map((c) => this._parseComment(c))
            return {
                comments: list,
                maxPage: Math.max(1, Number(data.pages) || 1),
            }
        },

        onClickTag: (namespace, tag) => {
            if (namespace === "Categories") {
                return {
                    page: "category",
                    attributes: { category: tag, param: "tag:" + tag },
                }
            }
            if (namespace === "Author" || namespace === "Artist") {
                return { page: "search", attributes: { text: tag } }
            }
            return null
        },

        link: {
            domains: ["manga18.club", "www.manga18.club", "manga18.us", "www.manga18.us"],
            linkToId: (url) => {
                const m = String(url).match(/\/manhwa\/([^\/?#]+)/)
                return m ? m[1] : null
            },
        },
    }

    // ---------- 翻译 ----------

    translation = {
        "zh_CN": {
            "最新更新": "最新更新",
            "最多浏览": "最多浏览",
            "按标签": "按标签",
            "浏览": "浏览",
            "标签": "标签",
            "排序": "排序",
            "最新": "最新",
            "A-Z": "A-Z",
            "Author": "作者",
            "Artist": "画师",
            "Categories": "分类",
            "Status": "状态",
            "Other name": "别名",
            "Views": "浏览量",
            "编号": "编号",
        },
        "zh_TW": {
            "最新更新": "最新更新",
            "最多浏览": "最多瀏覽",
            "按标签": "按標籤",
            "浏览": "瀏覽",
            "标签": "標籤",
            "排序": "排序",
            "最新": "最新",
            "A-Z": "A-Z",
            "Author": "作者",
            "Artist": "畫師",
            "Categories": "分類",
            "Status": "狀態",
            "Other name": "別名",
            "Views": "瀏覽量",
            "编号": "編號",
        },
        "en": {
            "最新更新": "Latest",
            "最多浏览": "Most viewed",
            "按标签": "By tag",
            "浏览": "Browse",
            "标签": "Tag",
            "排序": "Sort",
            "最新": "Latest",
            "A-Z": "A-Z",
            "Author": "Author",
            "Artist": "Artist",
            "Categories": "Categories",
            "Status": "Status",
            "Other name": "Other name",
            "Views": "Views",
            "编号": "ID",
        },
    }
}
