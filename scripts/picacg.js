// Picacg (哔咔漫画) 漫画源 — VeneraNext
// 基于 venera-configs 上游 picacg.js v1.0.6（社区优化版 v1.0.7）重构。
// v1.1.2：新增 API 地址自动检测与回退（启动时后台探测设置的地址，不可达就回退官方默认地址）。
// v1.1.1：统一请求层（签名 / 401 重登 / Error）；修复评论签名 path、loadInfo 重登后仍抛错、
//         分页死循环与 explore maxPage；章节 key 用 order；分页并发；详情页显示编号；
//         新增 idMatch / link；移除无用的 App 版本设置（协议版本号固定写在请求头里）。

class Picacg extends ComicSource {
    name = "Picacg"

    key = "picacg"

    version = "1.1.2"

    minAppVersion = "1.17.0"

    url = ""

    static defaultApiUrl = "https://picaapi.picacomic.com"

    apiKey = "C69BAF41DA5ABD1FFEDC6D2FEA56B"

    // 并发 401 时共享同一个重登任务
    _reloginTask = null

    // 自动探测得到的可用 API 地址，以及探测时对应的 base_url 设置值
    _activeBase = ""
    _activeBaseFor = ""

    // ---------- 基础请求 ----------

    // 源设置里的 base_url（默认官方地址）
    _configuredBase() {
        let url = String(this.loadSetting("base_url") || "").trim()
        url = url.replace(/\/+$/, "")
        return url || Picacg.defaultApiUrl
    }

    // 当前使用的 API 地址：优先用自动探测的结果；设置里的 base_url 变了就改用新设置值
    _baseUrl() {
        const configured = this._configuredBase()
        if (this._activeBase && this._activeBaseFor === configured) {
            return this._activeBase
        }
        return configured
    }

    // 候选地址：设置值（默认官方）→ 官方默认
    _baseCandidates() {
        const candidates = [this._configuredBase()]
        if (candidates.indexOf(Picacg.defaultApiUrl) === -1) {
            candidates.push(Picacg.defaultApiUrl)
        }
        return candidates
    }

    _alternateBase(current) {
        const norm = String(current).replace(/\/+$/, "")
        for (const base of this._baseCandidates()) {
            if (base !== norm) return base
        }
        return ""
    }

    // 轻量探测：200 或 401（未登录）都说明这个地址是活的
    async _probeBase(base) {
        const path = 'comics/random'
        try {
            const res = await Network.get(`${base}/${path}`, this.buildHeaders('GET', path, this.loadData('token') || ''))
            return res.status === 200 || res.status === 401
        } catch (e) {
            return false
        }
    }

    init() {
        // 后台自动检测可用的 API 地址，不阻塞启动
        this._autoDetectBase().catch(() => { })
    }

    async _autoDetectBase() {
        const configured = this._configuredBase()
        for (const base of this._baseCandidates()) {
            if (await this._probeBase(base)) {
                this._activeBase = base
                this._activeBaseFor = configured
                return base
            }
        }
        return ""
    }

    _cleanPath(path) {
        return String(path).replace(/^\/+/, "")
    }

    createSignature(path, nonce, time, method) {
        let data = path + time + nonce + method + this.apiKey
        let key = '~d}$Q7$eIni=V)9\\RK/P.RM4;9[7|@/CA}b~OW!3?EV`:<>M7pddUBL5n|0/*Cn'
        let s = Convert.encodeUtf8(key)
        let h = Convert.encodeUtf8(data.toLowerCase())
        return Convert.hmacString(s, h, 'sha256')
    }

    buildHeaders(method, path, token) {
        let cleanPath = this._cleanPath(path)
        let uuid = createUuid()
        let nonce = uuid.replace(/-/g, '')
        let time = (new Date().getTime() / 1000).toFixed(0)
        let signature = this.createSignature(cleanPath, nonce, time, method.toUpperCase())
        return {
            "api-key": "C69BAF41DA5ABD1FFEDC6D2FEA56B",
            "accept": "application/vnd.picacomic.com.v1+json",
            "app-channel": this.loadSetting('appChannel') || "3",
            "authorization": token ?? "",
            "time": time,
            "nonce": nonce,
            "app-version": "2.2.1.3.3.4",
            "app-uuid": "defaultUuid",
            "image-quality": this.loadSetting('imageQuality') || "original",
            "app-platform": "android",
            "app-build-version": "45",
            "Content-Type": "application/json; charset=UTF-8",
            "user-agent": "okhttp/3.8.1",
            "version": "v1.5.4",
            "signature": signature,
            // 上游 v1.0.6 为修复登录/图片加载问题特意添加，保留（VeneraNext 会为带此 header 的请求新建 Dio/HttpClient）
            "http_client": "dart:io",
        }
    }

    _requireLogin() {
        if (!this.isLogged) {
            throw new Error("请先登录哔咔账号")
        }
    }

    _errorText(res) {
        let message = ""
        try {
            let json = JSON.parse(res.body)
            if (json) {
                message = json.message || json.error || json.msg || ""
            }
        } catch (e) { }
        if (typeof message !== "string") message = JSON.stringify(message)
        if (!message) message = `HTTP ${res.status}`
        return `请求失败：${message}`
    }

    /**
     * 登录过期时重登一次；并发调用会等待同一个重登任务
     */
    async _relogin() {
        if (!this.isLogged) {
            throw new Error("请先登录哔咔账号")
        }
        const account = this.loadData('account')
        if (!Array.isArray(account) || account.length < 2) {
            throw new Error("Login expired")
        }
        if (!this._reloginTask) {
            this._reloginTask = (async () => {
                try {
                    await this.account.login(account[0], account[1])
                } finally {
                    this._reloginTask = null
                }
            })()
        }
        await this._reloginTask
    }

    /**
     * 统一请求：method = 'GET' | 'POST'
     * path 可带查询串（例如 comics?page=1&s=dd），不要带域名，可带可不带开头斜杠
     * POST 的 body 传普通对象，会自动 JSON.stringify（不传则发 {}）
     */
    async _request(method, path, body) {
        method = String(method).toUpperCase()
        const cleanPath = this._cleanPath(path)
        const payload = body === undefined ? '{}' : JSON.stringify(body)

        const send = async (base, token) => {
            const url = `${base}/${cleanPath}`
            const headers = this.buildHeaders(method, cleanPath, token)
            if (method === 'POST') {
                return await Network.post(url, headers, payload)
            }
            return await Network.get(url, headers)
        }

        let base = this._baseUrl()
        let res
        try {
            res = await send(base, this.loadData('token') || '')
        } catch (e) {
            // 网络层失败：换另一个候选地址（通常是官方默认地址）再试一次
            const alt = this._alternateBase(base)
            if (!alt) throw new Error("网络请求失败：" + (e && e.message ? e.message : e))
            base = alt
            this._activeBase = base
            this._activeBaseFor = this._configuredBase()
            res = await send(base, this.loadData('token') || '')
        }

        if (res.status === 401) {
            await this._relogin()
            res = await send(this._baseUrl(), this.loadData('token') || '')
            if (res.status === 401) {
                throw new Error("Login expired")
            }
        } else if (res.status >= 500) {
            // 服务器 5xx：换另一个候选地址再试一次
            const alt = this._alternateBase(base)
            if (alt) {
                try {
                    const retry = await send(alt, this.loadData('token') || '')
                    if (retry.status < 500) {
                        base = alt
                        this._activeBase = base
                        this._activeBaseFor = this._configuredBase()
                        res = retry
                    }
                } catch (e) { }
            }
        }

        if (res.status !== 200) {
            throw new Error(this._errorText(res))
        }
        try {
            return JSON.parse(res.body)
        } catch (e) {
            throw new Error("接口返回了无法解析的数据")
        }
    }

    // ---------- 数据结构 ----------

    _thumbUrl(thumb) {
        if (!thumb || !thumb.fileServer) return ""
        return thumb.fileServer + '/static/' + thumb.path
    }

    parseComic(comic) {
        let tags = []
        tags.push(...(comic.tags ?? []))
        tags.push(...(comic.categories ?? []))
        const likes = comic.totalLikes ?? comic.likesCount
        return new Comic({
            id: comic._id,
            title: comic.title,
            subtitle: comic.author,
            cover: this._thumbUrl(comic.thumb),
            tags: tags,
            description: likes != null ? `${likes} likes` : "",
            maxPage: comic.pagesCount,
        })
    }

    /**
     * 解析 comics 字段：可能是数组（榜单/随机）或分页对象 {docs, pages}
     */
    _comicList(json) {
        const box = json && json.data ? json.data.comics : null
        if (!box) return { comics: [], maxPage: 1 }
        if (Array.isArray(box)) {
            return { comics: box.map((c) => this.parseComic(c)), maxPage: 1 }
        }
        return {
            comics: (box.docs || []).map((c) => this.parseComic(c)),
            maxPage: Math.max(1, Number(box.pages) || 1),
        }
    }

    /**
     * 先取第 1 页得到 pages，再并发拉取剩余页
     * @param pathForPage (page: number) => string
     * @param pick (json) => { docs: any[], pages?: number }
     */
    async _fetchAllPages(pathForPage, pick) {
        const first = pick(await this._request('GET', pathForPage(1))) || {}
        const pages = Math.min(Math.max(1, Number(first.pages) || 1), 200)
        let docs = (first.docs || []).slice()
        if (pages > 1) {
            const tasks = []
            for (let i = 2; i <= pages; i++) {
                tasks.push(this._request('GET', pathForPage(i)))
            }
            const results = await Promise.all(tasks)
            for (const json of results) {
                const part = pick(json) || {}
                docs = docs.concat(part.docs || [])
            }
        }
        return docs
    }

    _formatDate(value) {
        if (!value) return ""
        const d = new Date(value)
        if (isNaN(d.getTime())) return String(value).slice(0, 10)
        const pad = (n) => String(n).padStart(2, "0")
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }

    // ---------- 账号 ----------

    account = {
        login: async (account, pwd) => {
            const path = 'auth/sign-in'
            const res = await Network.post(
                `${this._baseUrl()}/${path}`,
                this.buildHeaders('POST', path, ''),
                JSON.stringify({ email: account, password: pwd })
            )
            let json = null
            try { json = JSON.parse(res.body) } catch (e) { }
            if (res.status !== 200 || !json || !json.data || !json.data.token) {
                let message = json && (json.message || json.error)
                if (!message) message = `登录失败 (HTTP ${res.status})`
                if (typeof message !== "string") message = JSON.stringify(message)
                throw new Error(message)
            }
            this.saveData('token', json.data.token)
            return 'ok'
        },

        logout: () => {
            this.deleteData('token')
        },

        registerWebsite: "https://manhuabika.com/pregister/?"
    }

    // ---------- 探索 ----------

    _leaderboardExplore(title, tt) {
        return {
            title: title,
            type: "multiPageComicList",
            load: async (page) => {
                this._requireLogin()
                const json = await this._request('GET', `comics/leaderboard?tt=${tt}&ct=VC`)
                return this._comicList(json)
            }
        }
    }

    explore = [
        {
            title: "Picacg Random",
            type: "multiPageComicList",
            load: async (page) => {
                this._requireLogin()
                const json = await this._request('GET', 'comics/random')
                return this._comicList(json)
            }
        },
        {
            title: "Picacg Latest",
            type: "multiPageComicList",
            load: async (page) => {
                this._requireLogin()
                const json = await this._request('GET', `comics?page=${page}&s=dd`)
                return this._comicList(json)
            }
        },
        this._leaderboardExplore("Picacg H24", "H24"),
        this._leaderboardExplore("Picacg D7", "D7"),
        this._leaderboardExplore("Picacg D30", "D30"),
    ]

    // ---------- 分类 ----------

    category = {
        title: "Picacg",
        parts: [
            {
                name: "主题",
                type: "fixed",
                categories: [
                    "大家都在看",
                    "大濕推薦",
                    "那年今天",
                    "官方都在看",
                    "嗶咔漢化",
                    "全彩",
                    "長篇",
                    "同人",
                    "短篇",
                    "圓神領域",
                    "碧藍幻想",
                    "CG雜圖",
                    "英語 ENG",
                    "生肉",
                    "純愛",
                    "百合花園",
                    "耽美花園",
                    "偽娘哲學",
                    "後宮閃光",
                    "扶他樂園",
                    "單行本",
                    "姐姐系",
                    "妹妹系",
                    "SM",
                    "性轉換",
                    "足の恋",
                    "人妻",
                    "NTR",
                    "強暴",
                    "非人類",
                    "艦隊收藏",
                    "Love Live",
                    "SAO 刀劍神域",
                    "Fate",
                    "東方",
                    "WEBTOON",
                    "禁書目錄",
                    "歐美",
                    "Cosplay",
                    "重口地帶"
                ],
                itemType: "category",
            }
        ],
        enableRankingPage: true,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            const type = param ?? 'c'
            const sort = (options && options[0]) || 'dd'
            const json = await this._request(
                'GET',
                `comics?page=${page}&${type}=${encodeURIComponent(category)}&s=${sort}`
            )
            return this._comicList(json)
        },
        optionList: [
            {
                label: "Sort",
                options: [
                    "dd-New to old",
                    "da-Old to new",
                    "ld-Most likes",
                    "vd-Most nominated",
                ],
            }
        ],
        ranking: {
            options: [
                "H24-Day",
                "D7-Week",
                "D30-Month",
            ],
            load: async (option, page) => {
                const json = await this._request('GET', `comics/leaderboard?tt=${option}&ct=VC`)
                return this._comicList(json)
            }
        }
    }

    // ---------- 搜索 ----------

    search = {
        load: async (keyword, options, page) => {
            const sort = (options && options[0]) || 'dd'
            const json = await this._request(
                'POST',
                `comics/advanced-search?page=${page}`,
                { keyword: String(keyword ?? '').trim(), sort: sort }
            )
            return this._comicList(json)
        },
        optionList: [
            {
                options: [
                    "dd-New to old",
                    "da-Old to new",
                    "ld-Most likes",
                    "vd-Most nominated",
                ],
                label: "Sort"
            }
        ]
    }

    // ---------- 收藏 ----------

    favorites = {
        multiFolder: false,
        addOrDelFavorite: async (comicId, folderId, isAdding) => {
            await this._request('POST', `comics/${comicId}/favourite`, {})
            return 'ok'
        },
        loadComics: async (page, folder) => {
            this._requireLogin()
            const sort = this.loadSetting('favoriteSort') || 'dd'
            const json = await this._request('GET', `users/favourite?page=${page}&s=${sort}`)
            return this._comicList(json)
        }
    }

    // ---------- 单本漫画 ----------

    _parseComment(c) {
        const user = c._user || {}
        const avatar = user.avatar ? this._thumbUrl(user.avatar) : undefined
        return new Comment({
            userName: user.name || "",
            avatar: avatar,
            id: c._id,
            content: c.content || "",
            isLiked: c.isLiked ?? false,
            score: c.likesCount ?? 0,
            replyCount: c.commentsCount,
            time: c.created_at,
        })
    }

    comic = {
        loadInfo: async (id) => {
            // 统一请求层已处理 401 重登，这里不再手动 catch / 重试（旧版重登成功后仍 throw 原错误）
            const [infoJson, epsDocs, recJson] = await Promise.all([
                this._request('GET', `comics/${id}`),
                this._fetchAllPages(
                    (page) => `comics/${id}/eps?page=${page}`,
                    (json) => json.data.eps
                ),
                this._request('GET', `comics/${id}/recommendation`),
            ])

            const info = infoJson.data.comic
            const related = this._comicList(recJson).comics

            // 章节 key 直接用接口的 order（旧版用排序后的顺序号 j，order 不连续时会取错章节）
            const sorted = epsDocs.slice().sort((a, b) => Number(a.order) - Number(b.order))
            const chapters = {}
            for (let i = 0; i < sorted.length; i++) {
                const ep = sorted[i]
                const order = ep.order != null ? String(ep.order) : String(i + 1)
                const title = String(ep.title ?? "").trim() || `第${order}话`
                chapters[order] = title
            }

            let tags = {}
            // 详情页「信息」区域显示哔咔编号（24 位 hex），点击不触发搜索、长按可复制
            tags['编号'] = [String(id)]
            if (info.author) {
                tags['Author'] = [info.author]
            }
            if (info.chineseTeam) {
                tags['Chinese Team'] = [info.chineseTeam]
            }
            tags['Categories'] = info.categories ?? []
            tags['Tags'] = info.tags ?? []

            const uploader = info._creator && info._creator.name ? info._creator.name : undefined

            return new ComicDetails({
                title: info.title ?? "",
                cover: this._thumbUrl(info.thumb),
                description: info.description ?? "",
                tags: tags,
                chapters: chapters,
                isFavorite: info.isFavourite ?? false,
                isLiked: info.isLiked ?? false,
                recommend: related,
                commentCount: info.commentsCount,
                likesCount: info.likesCount,
                uploader: uploader,
                updateTime: this._formatDate(info.updated_at),
                maxPage: info.pagesCount,
            })
        },

        loadEp: async (comicId, epId) => {
            const order = String(epId ?? "").replace(/^ep_/, "")
            const docs = await this._fetchAllPages(
                (page) => `comics/${comicId}/order/${order}/pages?page=${page}`,
                (json) => json.data.pages
            )
            const images = docs.map((p) => {
                if (!p.media) return ""
                return p.media.fileServer + '/static/' + p.media.path
            }).filter((u) => u !== "")
            return { images: images }
        },

        likeComic: async (id, isLike) => {
            await this._request('POST', `comics/${id}/like`, {})
            return 'ok'
        },

        onImageLoad: (url, comicId, epId) => {
            return {
                url: url,
                headers: {
                    "user-agent": "okhttp/3.8.1",
                }
            }
        },

        onThumbnailLoad: (url) => {
            return {
                url: url,
                headers: {
                    "user-agent": "okhttp/3.8.1",
                }
            }
        },

        loadComments: async (comicId, subId, page, replyTo) => {
            const path = replyTo
                ? `comments/${replyTo}/childrens?page=${page}`
                : `comics/${comicId}/comments?page=${page}`
            const json = await this._request('GET', path)
            const box = json.data.comments || {}
            return {
                comments: (box.docs || []).map((c) => this._parseComment(c)),
                maxPage: Math.max(1, Number(box.pages) || 1),
            }
        },

        sendComment: async (comicId, subId, content, replyTo) => {
            const path = replyTo
                ? `comments/${replyTo}`
                : `comics/${comicId}/comments`
            await this._request('POST', path, { content: content })
            return 'ok'
        },

        likeComment: async (comicId, subId, commentId, isLike) => {
            await this._request('POST', `comments/${commentId}/like`, {})
            return 'ok'
        },

        // 粘贴漫画页链接时识别 24 位 hex 的漫画 id
        link: {
            domains: [
                "manhuabika.com",
                "www.manhuabika.com",
                "picacomic.com",
                "www.picacomic.com",
            ],
            linkToId: (url) => {
                const match = String(url).match(/[0-9a-fA-F]{24}/)
                return match ? match[0] : null
            },
        },

        idMatch: "^[0-9a-fA-F]{24}$",

        onClickTag: (namespace, tag) => {
            if (namespace === '编号') {
                return null
            }
            if (namespace === 'Author') {
                return {
                    page: 'category',
                    attributes: { category: tag, param: 'a' },
                }
            } else if (namespace === 'Categories') {
                return {
                    page: 'category',
                    attributes: { category: tag, param: 'c' },
                }
            } else {
                return {
                    page: 'search',
                    attributes: { text: tag },
                }
            }
        }
    }

    // ---------- 设置 ----------

    settings = {
        base_url: {
            title: "API地址(地址末尾不要添加斜杠)",
            type: "input",
            validator: "^https?://.+",
            default: Picacg.defaultApiUrl,
        },
        'imageQuality': {
            type: 'select',
            title: 'Image quality',
            options: [
                { value: 'original' },
                { value: 'medium' },
                { value: 'low' },
            ],
            default: 'original',
        },
        'appChannel': {
            type: 'select',
            title: 'App channel',
            options: [
                { value: '1' },
                { value: '2' },
                { value: '3' },
            ],
            default: '3',
        },
        'favoriteSort': {
            type: 'select',
            title: 'Favorite sort',
            options: [
                { value: 'dd', text: 'New to old' },
                { value: 'da', text: 'Old to new' },
            ],
            default: 'dd',
        },
    }

    translation = {
        'zh_CN': {
            'Picacg Random': "哔咔随机",
            'Picacg Latest': "哔咔最新",
            'Picacg H24': "哔咔日榜",
            'Picacg D7': "哔咔周榜",
            'Picacg D30': "哔咔月榜",
            'New to old': "新到旧",
            'Old to new': "旧到新",
            'Most likes': "最多喜欢",
            'Most nominated': "最多指名",
            'Day': "日",
            'Week': "周",
            'Month': "月",
            'Author': "作者",
            'Chinese Team': "汉化组",
            'Categories': "分类",
            'Tags': "标签",
            '编号': "编号",
            'Image quality': "图片质量",
            'App channel': "分流",
            'Favorite sort': "收藏排序",
            'Sort': "排序",
        },
        'zh_TW': {
            'Picacg Random': "哔咔隨機",
            'Picacg Latest': "哔咔最新",
            'Picacg H24': "哔咔日榜",
            'Picacg D7': "哔咔周榜",
            'Picacg D30': "哔咔月榜",
            'New to old': "新到舊",
            'Old to new': "舊到新",
            'Most likes': "最多喜歡",
            'Most nominated': "最多指名",
            'Day': "日",
            'Week': "周",
            'Month': "月",
            'Author': "作者",
            'Chinese Team': "漢化組",
            'Categories': "分類",
            'Tags': "標籤",
            '编号': "編號",
            'Image quality': "圖片質量",
            'App channel': "分流",
            'Favorite sort': "收藏排序",
            'Sort': "排序",
        },
        'en': {
            'New to old': "New to old",
            'Old to new': "Old to new",
            'Most likes': "Most likes",
            'Most nominated': "Most nominated",
            'Day': "Day",
            'Week': "Week",
            'Month': "Month",
            'Author': "Author",
            'Chinese Team': "Chinese Team",
            'Categories': "Categories",
            'Tags': "Tags",
            '编号': "ID",
            'Image quality': "Image quality",
            'App channel': "App channel",
            'Favorite sort': "Favorite sort",
            'Sort': "Sort",
        },
    }
}
