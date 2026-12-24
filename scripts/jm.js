/**
 * 禁漫天堂 (JMComic) 漫画源 — Venera / VeneraNext
 *
 * 基于 venera-app/venera-configs 的 jm.js (v1.4.0) 更新维护。
 *
 * v1.5.0 主要更新：
 * 1. 同步禁漫移动端 APP 2.1.14：X-Requested-With 改为 com.JMComic3.app，tokenparam 使用当前版本号。
 * 2. API 域名改为从官方域名服务器动态获取（3 个源），内置备用域名同步为 2026-12 可用列表；
 *    单个线路随机 500/空响应时自动切换其他线路重试。
 * 3. 图床地址改为按图片分流实时读取 /setting 的 img_host（带 6 小时缓存与内置备用图床），
 *    图片加载失败时自动切换备用图床。
 * 4. 图片切割张数按接口返回的 scramble_id 计算（不再固定 220980），并修正 .jpg/.webp 文件名解析。
 * 5. 适配 VeneraNext：章节改为普通对象（ep_ 前缀，避免数字键被引擎重排）；
 *    收藏回调只接收三个参数；onThumbnailLoad 保持同步；401 统一抛 "Login expired"。
 * 6. 首次请求前自动补种 Cookie（禁漫移动端接口依赖 /setting 下发的 Cookie）。
 *
 * v1.5.1：
 * - 漫画详情页「信息」区域新增「编号」标签，显示禁漫作品编号（长按可复制，点击不触发搜索）。
 *
 * v1.6.0：
 * - 账号页新增「注册账号 / Create Account」入口：registerWebsite 指向禁漫官网注册页
 *   https://18comic.vip/signup （VeneraNext 只支持跳转外部注册页，注册完成后回 App 登录）。
 */

class JM extends ComicSource {
    name = "禁漫天堂"

    key = "jm"

    version = "1.6.0"

    minAppVersion = "1.17.0"

    // 单独使用本文件时不需要在线更新地址
    url = ""

    // ---------- 禁漫客户端常量 ----------

    static appVersion = "2.1.14"

    static appPackage = "com.JMComic3.app"

    static userAgent = "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36"

    // 域名服务器不可用时的兜底线路
    static fallbackServers = [
        "www.cdnutc.club",
        "www.cdnutc.cc",
        "www.cdngwc.net",
        "www.cdngwc.club",
        "www.cdnutc.me",
    ]

    static apiDomains = JM.fallbackServers

    // 图片分流读取失败时的兜底图床
    static fallbackImageHosts = [
        "https://cdn-msp.jmapiproxy1.cc",
        "https://cdn-msp.jmapiproxy2.cc",
        "https://cdn-msp.jmapiproxy3.cc",
        "https://cdn-msp.jmandjonproxy.vip",
        "https://cdn-msp.jmapinodeudzn.net",
    ]

    static domainServerSecret = "diosfjckwpqpdfjkvnqQjsik"

    static domainServerUrls = [
        "https://rup4a04-c01.tos-ap-southeast-1.bytepluses.com/newsvr-2025.txt",
        "https://rup4a04-c02.tos-cn-hongkong.bytepluses.com/newsvr-2025.txt",
        "https://rup4a04-c03.tos-cn-beijing.bytepluses.com.cn/newsvr-2025.txt",
    ]

    // 接口未返回 scramble_id 时使用禁漫默认值
    static defaultScrambleId = 220980

    // ---------- 运行期状态 ----------

    // 当前图床，形如 https://cdn-msp2.jmapiproxy3.cc
    _imageHost = ""

    // 章节 scramble_id 缓存：{ [photoId]: number }
    _scrambleCache = {}

    // 已完成 Cookie 初始化的域名
    _cookieDomain = ""

    _cookieTask = null

    _cookieDone = {}

    // 线路健康度：{ [domain]: 失败时间 }
    _badDomains = {}

    // 最近一次成功的线路，下次请求优先使用
    _goodDomain = ""

    _lastDomain = ""

    _checkInRunning = false

    // ---------- 基础工具 ----------

    get ua() {
        return JM.userAgent
    }

    get baseUrl() {
        const domains = JM.apiDomains
        let index = parseInt(this.loadSetting("apiDomain"), 10) - 1
        if (!(index >= 0 && index < domains.length)) index = 0
        return "https://" + domains[index]
    }

    get imageUrl() {
        return this._imageHost || JM.fallbackImageHosts[0]
    }

    _md5Hex(text) {
        return Convert.hexEncode(Convert.md5(Convert.encodeUtf8(text)))
    }

    _domainIndex() {
        const domains = JM.apiDomains
        let index = parseInt(this.loadSetting("apiDomain"), 10) - 1
        if (!(index >= 0 && index < domains.length)) index = 0
        return index
    }

    _apiHeaders(time) {
        return {
            "Accept": "*/*",
            "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
            "Connection": "keep-alive",
            "Origin": "https://localhost",
            "Referer": "https://localhost/",
            "User-Agent": this.ua,
            "X-Requested-With": JM.appPackage,
            "Authorization": "Bearer",
            "token": this._md5Hex(`${time}18comicAPPContent`),
            "tokenparam": `${time},${JM.appVersion}`,
        }
    }

    _imageHeaders() {
        return {
            "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
            "Referer": "https://localhost/",
            "User-Agent": this.ua,
            "X-Requested-With": JM.appPackage,
        }
    }

    _coverUrl(id) {
        return `${this.imageUrl}/media/albums/${id}_3x4.jpg`
    }

    _photoUrl(photoId, fileName) {
        return `${this.imageUrl}/media/photos/${photoId}/${fileName}`
    }

    _avatarUrl(fileName) {
        return `${this.imageUrl}/media/users/${fileName}`
    }

    /**
     * 把用户输入（jm123456、123456、带章节前缀的 ep_123456 等）清洗成纯数字 id
     */
    _normalizeId(input) {
        let text = String(input ?? "").trim()
        text = text.replace(/^[Jj][Mm][\s:：-]*/, "")
        const match = text.match(/\d+/)
        return match ? match[0] : text
    }

    /**
     * 章节 id 统一为纯数字；无章节作品回退到漫画 id
     */
    _photoId(epId, comicId) {
        if (epId == null || epId === "") return this._normalizeId(comicId)
        let text = String(epId)
        if (text.startsWith("ep_")) text = text.substring(3)
        return this._normalizeId(text)
    }

    /**
     * 解密接口返回的 data 字段，并裁剪到 JSON 主体
     */
    _decryptData(encoded, time) {
        const key = Convert.encodeUtf8(this._md5Hex(`${time}185Hcomic3PAPP7R`))
        const raw = Convert.decryptAesEcb(Convert.decodeBase64(encoded), key)
        if (raw == null) return ""
        let text = Convert.decodeUtf8(raw)
        if (!text) return ""
        const start = text.search(/[\[{]/)
        const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"))
        if (start < 0 || end <= start) return ""
        return text.substring(start, end + 1)
    }

    /**
     * 域名服务器返回的加密文本（time 为空字符串）
     */
    _decryptServerText(encoded) {
        const key = Convert.encodeUtf8(this._md5Hex(JM.domainServerSecret))
        const raw = Convert.decryptAesEcb(Convert.decodeBase64(encoded), key)
        if (raw == null) return ""
        let text = Convert.decodeUtf8(raw)
        const start = text.search(/[\[{]/)
        const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"))
        if (start < 0 || end <= start) return ""
        return text.substring(start, end + 1)
    }

    /**
     * 解析接口 JSON；data 为加密字符串时先解密
     * @returns {any} 已解析的数据；无法解析时返回 undefined
     */
    _parseResponse(body, time) {
        let json = null
        try {
            json = JSON.parse(body)
        } catch (e) {
            return undefined
        }
        if (json == null || typeof json !== "object") return undefined
        if (json.code === 401) throw this._loginExpired(body)
        if (json.code !== undefined && json.code !== 200) {
            const message = json.errorMsg || json.msg || `接口错误 (${json.code})`
            throw new Error(message)
        }
        let data = json.data
        if (data === null) return null
        if (data === undefined) return undefined
        if (typeof data !== "string") return data
        const text = this._decryptData(data, time)
        if (!text) return undefined
        try {
            return JSON.parse(text)
        } catch (e) {
            return text
        }
    }

    _loginExpired(body) {
        let message = ""
        try {
            const json = JSON.parse(body)
            message = json.errorMsg || json.msg || ""
        } catch (e) { }
        if (this.isLogged) return new Error("Login expired")
        return new Error(message || "请先登录禁漫账号")
    }

    /**
     * 禁漫移动端接口依赖 /setting 下发的 Cookie；缺失时接口会随机返回 500
     */
    async _ensureCookies(domain) {
        if (!domain) domain = this.baseUrl.replace(/^https?:\/\//, "").split("/")[0]
        if (this._cookieDone[domain]) return
        if (this._cookieTask) return this._cookieTask

        this._cookieTask = (async () => {
            const time = Math.floor(Date.now() / 1000)
            try {
                const res = await Network.get(`https://${domain}/setting?app_img_shunt=1&express=`, this._apiHeaders(time))
                if (res && res.status === 200) {
                    this._cookieDone[domain] = true
                    this._cookieDomain = domain
                    try {
                        const setting = this._parseResponse(res.body, time)
                        if (setting && setting.img_host && !this._imageHost) {
                            this._imageHost = setting.img_host
                        }
                    } catch (e) { }
                }
            } catch (e) {
                // 忽略：下一次请求会再尝试
            }
        })()

        try {
            await this._cookieTask
        } finally {
            this._cookieTask = null
        }
    }

    /**
     * 线路排序：优先用户选择的线路，10 分钟内失败过的线路排到最后
     */
    _candidateDomains() {
        const domains = JM.apiDomains
        const now = Date.now()
        const ordered = []

        // 上次成功的线路优先
        if (this._goodDomain && domains.indexOf(this._goodDomain) !== -1) {
            ordered.push(this._goodDomain)
        }

        const start = this._domainIndex()
        for (let i = 0; i < domains.length; i++) {
            const domain = domains[(start + i) % domains.length]
            if (ordered.indexOf(domain) === -1) ordered.push(domain)
        }

        const fresh = []
        const stale = []
        for (const domain of ordered) {
            const failedAt = this._badDomains[domain]
            if (failedAt && now - failedAt < 10 * 60 * 1000) stale.push(domain)
            else fresh.push(domain)
        }
        return fresh.concat(stale)
    }

    _rememberDomain(domain) {
        this._lastDomain = domain
        if (this._goodDomain === domain) return
        this._goodDomain = domain
        this.saveData("goodDomain", { domain: domain, at: Date.now() })
    }

    _markBadDomain(domain) {
        this._badDomains[domain] = Date.now()
    }

    _clearBadDomain(domain) {
        delete this._badDomains[domain]
    }

    /**
     * 请求接口，失败时在 2~3 条线路间自动重试
     */
    async _request(path, method = "GET", body = null, validator = null) {
        const domains = this._candidateDomains()
        let lastError = null

        for (const domain of domains) {
            const time = Math.floor(Date.now() / 1000)
            const headers = this._apiHeaders(time)
            if (body != null) headers["Content-Type"] = "application/x-www-form-urlencoded"

            // 禁漫接口依赖 /setting 下发的 Cookie，每个线路单独预热一次
            await this._ensureCookies(domain)

            let res = null
            try {
                const url = `https://${domain}${path}`
                res = method === "POST"
                    ? await Network.post(url, headers, body)
                    : await Network.get(url, headers)
            } catch (e) {
                lastError = e
                this._markBadDomain(domain)
                continue
            }

            if (res.status === 401) throw this._loginExpired(res.body)
            if (res.status !== 200) {
                lastError = new Error(`线路异常 (HTTP ${res.status})`)
                this._markBadDomain(domain)
                continue
            }

            // 业务错误（无效漫画码、未登录等）直接抛出，不再尝试其他线路
            const parsed = this._parseResponse(res.body, time)
            if (parsed === undefined) {
                lastError = new Error("线路返回了无效数据")
                this._markBadDomain(domain)
                continue
            }

            // 部分节点会返回 200 + 空数据，换线路重试
            if (validator && !validator(parsed)) {
                lastError = new Error("线路返回了空数据")
                this._markBadDomain(domain)
                continue
            }

            this._clearBadDomain(domain)
            this._rememberDomain(domain)
            return parsed
        }

        if (lastError) console.log("请求失败", path, lastError.message)
        throw new Error("网络请求失败，请稍后重试或切换 API 线路")
    }

    get(path, validator = null) {
        return this._request(path, "GET", null, validator)
    }

    post(path, body, validator = null) {
        return this._request(path, "POST", body, validator)
    }

    // ---------- 初始化 ----------

    init() {
        this._restoreImageHostCache()
        const savedDomain = this.loadData("goodDomain")
        if (savedDomain && savedDomain.domain) this._goodDomain = savedDomain.domain
        // 不阻塞安装/重载，后台补齐 Cookie、域名与图床
        this._bootstrap().catch((e) => console.log("初始化失败", e))
    }

    _restoreImageHostCache() {
        const cached = this.loadData("imageHostCache")
        if (cached && cached.host && cached.at && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
            this._imageHost = cached.host
        }
    }

    async _bootstrap() {
        try {
            await this._ensureCookies(this.baseUrl.replace(/^https?:\/\//, "").split("/")[0])
        } catch (e) { }
        if (this.loadSetting("refreshDomainsOnStart")) {
            try {
                await this.refreshApiDomains(false)
            } catch (e) { }
        }
        try {
            await this.refreshImageHost(false)
        } catch (e) { }
    }

    // ---------- 域名与图床 ----------

    async refreshApiDomains(showConfirmDialog) {
        let servers = []
        for (const url of JM.domainServerUrls) {
            try {
                const res = await fetch(url, { headers: { "User-Agent": this.ua } })
                if (res.status !== 200) continue
                const text = await res.text()
                const json = JSON.parse(this._decryptServerText(text.trim()))
                if (json && Array.isArray(json.Server) && json.Server.length > 0) {
                    servers = json.Server.slice(0, 5)
                    break
                }
            } catch (e) {
                continue
            }
        }

        const success = servers.length > 0
        if (!success) servers = JM.fallbackServers

        let message = ""
        for (let i = 0; i < servers.length; i++) {
            message += `线路${i + 1}:  ${servers[i]}\n`
        }

        const apply = () => {
            JM.apiDomains = servers
            UI.showMessage("已更新 " + servers.length + " 条线路")
        }

        if (showConfirmDialog) {
            UI.showDialog(
                success ? "域名列表已更新" : "更新失败，使用内置域名",
                message,
                [
                    { text: "取消", callback: () => { } },
                    { text: "应用", callback: apply }
                ]
            )
        } else {
            JM.apiDomains = servers
        }
    }

    async refreshImageHost(showMessage) {
        const shunt = parseInt(this.loadSetting("imageStream"), 10) || 1

        if (!showMessage) {
            const cached = this.loadData("imageHostCache")
            if (cached && cached.host && cached.at && Date.now() - cached.at < 6 * 60 * 60 * 1000) {
                this._imageHost = cached.host
                return
            }
        }

        const setting = await this.get(`/setting?app_img_shunt=${shunt}&express=`)
        if (setting && setting.img_host) {
            this._imageHost = setting.img_host
            this.saveData("imageHostCache", { host: setting.img_host, at: Date.now() })
            if (showMessage) UI.showMessage(`图片分流 ${shunt}:\n${setting.img_host}`)
        } else if (showMessage) {
            UI.showMessage("未能获取图片分流地址")
        }
    }

    // ---------- 列表解析 ----------

    _parseComic(comic) {
        const id = String(comic.id ?? "")
        const tags = []
        if (comic.category && comic.category.title) tags.push(comic.category.title)
        if (comic.category_sub && comic.category_sub.title) tags.push(comic.category_sub.title)
        return new Comic({
            id: id,
            title: comic.name ?? "",
            subtitle: comic.author ?? "",
            cover: this._coverUrl(id),
            tags: tags,
            description: comic.description ?? "",
        })
    }

    _parsePage(data, pageSize) {
        const list = data.content || data.list || []
        const total = Number(data.total) || 0
        return {
            comics: list.map((e) => this._parseComic(e)),
            maxPage: Math.max(1, Math.ceil(total / pageSize)),
        }
    }

    // ---------- 探索 ----------

    explore = [
        {
            title: "禁漫天堂",
            type: "multiPartPage",

            load: async (page) => {
                const sections = await this.get("/promote?page=0")
                const result = []
                for (const section of sections) {
                    if (section.type === "library" || section.type === "novels") continue
                    const comics = (section.content || []).map((e) => this._parseComic(e))
                    if (comics.length === 0) continue
                    const part = { title: section.title, comics: comics }
                    if (section.type === "category_id" && section.slug) {
                        part.viewMore = {
                            page: "category",
                            attributes: { category: section.title, param: section.slug },
                        }
                    }
                    result.push(part)
                }
                return result
            },
        }
    ]

    // ---------- 分类 ----------

    category = {
        title: "禁漫天堂",
        parts: [
            {
                name: "每周必看",
                type: "fixed",
                categories: ["每周必看"],
                itemType: "category",
            },
            {
                name: "成人A漫",
                type: "fixed",
                categories: ["最新A漫", "同人", "单本", "短篇", "其他类", "韩漫", "美漫", "Cosplay", "3D", "禁漫汉化组"],
                itemType: "category",
                categoryParams: [
                    "0",
                    "doujin",
                    "single",
                    "short",
                    "another",
                    "hanman",
                    "meiman",
                    "another_cosplay",
                    "3D",
                    "禁漫漢化組"
                ],
            },
            {
                name: "主题A漫",
                type: "fixed",
                categories: [
                    "無修正", "劇情向", "青年漫", "校服", "純愛", "人妻", "教師", "百合",
                    "Yaoi", "性轉", "NTR", "女裝", "癡女", "全彩", "女性向", "完結"
                ],
                itemType: "search",
            },
            {
                name: "角色扮演",
                type: "fixed",
                categories: [
                    "御姐", "熟女", "巨乳", "貧乳", "女性支配", "教師", "女僕", "護士",
                    "泳裝", "眼鏡", "連褲襪", "其他制服", "兔女郎"
                ],
                itemType: "search",
            },
            {
                name: "特殊PLAY",
                type: "fixed",
                categories: [
                    "群交", "足交", "束縛", "肛交", "阿黑顏", "藥物", "扶他", "調教",
                    "野外露出", "催眠", "自慰", "觸手", "獸交", "亞人", "怪物女孩", "皮物", "ryona", "騎大車"
                ],
                itemType: "search",
            },
            {
                name: "其他标签",
                type: "fixed",
                categories: ["CG", "重口", "獵奇", "非H", "血腥暴力", "站長推薦"],
                itemType: "search",
            },
        ],
        enableRankingPage: true,
    }

    categoryComics = {
        load: async (category, param, options, page) => {
            if (category === "每周必看" || category === "每週必看") {
                let weekId = options && options[0]
                const weekType = (options && options[1]) || "manga"
                if (!weekId) {
                    const week = await this.get("/week")
                    weekId = week && week.categories && week.categories[0] ? week.categories[0].id : 1
                }
                const data = await this.get(`/week/filter?id=${weekId}&type=${weekType}&page=0`)
                return {
                    comics: ((data && data.list) || []).map((e) => this._parseComic(e)),
                    maxPage: 1,
                }
            }

            let key = param ?? category
            key = encodeURIComponent(key)
            const sort = (options && options[0]) || "mr"
            const data = await this.get(`/categories/filter?o=${sort}&c=${key}&page=${page}`)
            if (!data) return { comics: [], maxPage: 1 }
            return this._parsePage(data, 80)
        },

        optionLoader: async (category, param) => {
            if (category !== "每周必看" && category !== "每週必看") {
                return [
                    {
                        label: "排序",
                        options: [
                            "mr-最新",
                            "mv-總排行",
                            "mv_m-月排行",
                            "mv_w-周排行",
                            "mv_t-日排行",
                            "mp-最多圖片",
                            "tf-最多喜歡",
                        ],
                    }
                ]
            }

            const week = await this.get("/week")
            const options = []
            for (const e of (week.categories || [])) {
                options.push(`${e.id}-${e.time}`)
            }
            return [
                { label: "时间", options: options },
                {
                    label: "类型",
                    options: [
                        "manga-日漫",
                        "hanman-韓漫",
                        "another-其他",
                    ],
                },
            ]
        },

        ranking: {
            options: [
                "mv-總排行",
                "mv_m-月排行",
                "mv_w-周排行",
                "mv_t-日排行",
            ],
            load: async (option, page) => {
                return this.categoryComics.load("总排行", "0", [option], page)
            }
        }
    }

    // ---------- 搜索 ----------

    search = {
        load: async (keyword, options, page) => {
            let query = String(keyword ?? "").trim()
            query = encodeURIComponent(query).replace(/%20/g, "+")
            const sort = (options && options[0]) || "mr"
            let path = `/search?search_query=${query}&o=${sort}`
            if (page > 1) path += `&page=${page}`

            const data = await this.get(path)
            if (!data) return { comics: [], maxPage: 1 }

            if (data.redirect_aid) {
                const id = String(data.redirect_aid)
                let comic = new Comic({ id: id, title: `JM${id}`, cover: this._coverUrl(id) })
                try {
                    const info = await this.comic.loadInfo(id)
                    comic = new Comic({
                        id: id,
                        title: info.title,
                        cover: info.cover,
                        description: info.description,
                    })
                } catch (e) { }
                return { comics: [comic], maxPage: 1 }
            }

            return this._parsePage(data, 80)
        },

        optionList: [
            {
                type: "select",
                options: [
                    "mr-最新",
                    "mv-總排行",
                    "mv_m-月排行",
                    "mv_w-周排行",
                    "mv_t-日排行",
                    "mp-最多圖片",
                    "tf-最多喜歡",
                ],
                label: "排序",
            }
        ],
    }

    // ---------- 网络收藏 ----------

    favorites = {
        multiFolder: true,
        singleFolderForSingleComic: true,

        addOrDelFavorite: async (comicId, folderId, isAdding) => {
            const aid = this._normalizeId(comicId)
            if (isAdding) {
                await this.post("/favorite", `aid=${aid}`)
                if (folderId && folderId !== "0") {
                    await this.post("/favorite_folder", `type=move&folder_id=${folderId}&aid=${aid}`)
                }
            } else {
                await this.post("/favorite", `aid=${aid}`)
            }
        },

        loadFolders: async (comicId) => {
            const data = await this.get("/favorite")
            const folders = { "0": this.translate("All") }
            for (const folder of (data.folder_list || [])) {
                folders[String(folder.FID)] = folder.name
            }
            return { folders: folders, favorited: [] }
        },

        addFolder: async (name) => {
            await this.post("/favorite_folder", `type=add&folder_name=${encodeURIComponent(name)}`)
        },

        deleteFolder: async (folderId) => {
            await this.post("/favorite_folder", `type=del&folder_id=${folderId}`)
        },

        loadComics: async (page, folder) => {
            const order = this.loadSetting("favoriteOrder") || "mr"
            const folderId = folder || "0"
            const data = await this.get(`/favorite?folder_id=${folderId}&page=${page}&o=${order}`)
            return this._parsePage(data, 20)
        },
    }

    // ---------- 漫画详情 ----------

    comic = {
        loadInfo: async (id) => {
            const comicId = this._normalizeId(id)
            let data = await this.get(`/album?id=${comicId}`)
            if (!data) throw new Error("漫画不存在或已下架")

            // 传入的是章节 id 时，接口会返回所属本子，需要再取一次
            const seriesId = data && data.series_id != null ? String(data.series_id) : "0"
            if (seriesId !== "0" && seriesId !== "" && seriesId !== comicId) {
                data = await this.get(`/album?id=${seriesId}`)
            }

            const series = (data.series || []).slice().sort((a, b) => Number(a.sort) - Number(b.sort))
            const chapters = {}
            for (const chapter of series) {
                let title = String(chapter.name ?? "").trim()
                if (!title) title = `第${chapter.sort}话`
                chapters[`ep_${chapter.id}`] = title
            }
            if (Object.keys(chapters).length === 0) {
                chapters[`ep_${comicId}`] = "第1话"
            }

            const related = (data.related_list || []).map((e) => new Comic({
                id: String(e.id),
                title: e.name ?? "",
                subtitle: e.author ?? "",
                cover: this._coverUrl(e.id),
                description: e.description ?? "",
            }))

            let updateTime = ""
            if (data.addtime) {
                const date = new Date(Number(data.addtime) * 1000)
                const month = String(date.getMonth() + 1).padStart(2, "0")
                const day = String(date.getDate()).padStart(2, "0")
                updateTime = `${date.getFullYear()}-${month}-${day}`
            }

            const likes = Number(data.likes)

            return new ComicDetails({
                title: data.name ?? "",
                cover: this._coverUrl(comicId),
                description: data.description ?? "",
                tags: {
                    // 详情页「信息」区域显示禁漫编号，例如：编号 477089
                    "编号": [comicId],
                    "Author": data.author ?? [],
                    "Tag": data.tags ?? [],
                    "Work": data.works ?? [],
                    "Actor": data.actors ?? [],
                    "View": data.total_views ? [String(data.total_views)] : [],
                },
                chapters: chapters,
                recommend: related,
                likesCount: Number.isFinite(likes) ? likes : 0,
                isFavorite: data.is_favorite ?? false,
                isLiked: data.liked ?? false,
                updateTime: updateTime,
            })
        },

        loadEp: async (comicId, epId) => {
            const photoId = this._photoId(epId, comicId)
            const results = await Promise.all([
                this.get(
                    `/chapter?id=${photoId}`,
                    (data) => data && Array.isArray(data.images) && data.images.length > 0
                ).catch(() => null),
                this._getScrambleId(photoId),
            ])
            const data = results[0]
            this._scrambleCache[photoId] = results[1]
            if (!data) throw new Error("章节图片获取失败，请切换 API 线路后重试")

            const images = data.images.map((name) => this._photoUrl(photoId, name))
            return { images: images }
        },

        onImageLoad: (url, comicId, epId) => {
            const photoId = this._photoId(epId, comicId)
            const scrambleId = Object.prototype.hasOwnProperty.call(this._scrambleCache, photoId)
                ? this._scrambleCache[photoId]
                : JM.defaultScrambleId

            const number = this._scrambleNumber(parseInt(photoId, 10), url, scrambleId)
            return this._imageConfig(url, number)
        },

        onThumbnailLoad: (url) => {
            // VeneraNext 要求同步返回
            return { headers: this._imageHeaders() }
        },

        likeComic: async (id, isLike) => {
            const comicId = this._normalizeId(id)
            const data = await this.post("/like", `id=${comicId}`)
            if (data && (data.status === "error" || (data.code && data.code !== 200))) {
                throw new Error(data.msg || "点赞失败")
            }
        },

        loadComments: async (comicId, subId, page, replyTo) => {
            const id = this._normalizeId(comicId)
            let path = `/forum?mode=manhua&aid=${id}&page=${page}`
            if (replyTo) path += `&comment_id=${replyTo}`
            const data = await this.get(path)
            const list = (data && data.list) || []
            const comments = list.map((e) => new Comment({
                id: e.CID != null ? String(e.CID) : undefined,
                avatar: e.photo ? this._avatarUrl(e.photo) : undefined,
                userName: e.username ?? "",
                time: e.addtime != null ? String(e.addtime) : undefined,
                content: this._cleanHtml(e.content),
            }))
            return { comments: comments, maxPage: Math.floor((Number(data && data.total) || 0) / 6) + 1 }
        },

        sendComment: async (comicId, subId, content, replyTo) => {
            const id = this._normalizeId(comicId)
            let body = `video_id=${id}&comment=${encodeURIComponent(content)}&status=true`
            if (replyTo) body += `&comment_id=${replyTo}&is_reply=1&forum_subject=1`
            const data = await this.post("/comment", body)
            if (data && data.status === "fail") throw new Error(data.msg || "评论失败")
        },

        loadChapterComments: async (comicId, epId, page, replyTo) => {
            const id = this._photoId(epId, comicId)
            let path = `/forum?mode=manhua&aid=${id}&page=${page}`
            if (replyTo) path += `&comment_id=${replyTo}`
            const data = await this.get(path)
            const list = (data && data.list) || []
            const comments = list.map((e) => new Comment({
                id: e.CID != null ? String(e.CID) : undefined,
                avatar: e.photo ? this._avatarUrl(e.photo) : undefined,
                userName: e.username ?? "",
                time: e.addtime != null ? String(e.addtime) : undefined,
                content: this._cleanHtml(e.content),
            }))
            return { comments: comments, maxPage: Math.floor((Number(data && data.total) || 0) / 6) + 1 }
        },

        sendChapterComment: async (comicId, epId, content, replyTo) => {
            const id = this._photoId(epId, comicId)
            let body = `video_id=${id}&comment=${encodeURIComponent(content)}&status=true`
            if (replyTo) body += `&comment_id=${replyTo}&is_reply=1&forum_subject=1`
            const data = await this.post("/comment", body)
            if (data && data.status === "fail") throw new Error(data.msg || "评论失败")
        },

        // 支持直接粘贴漫画页链接
        link: {
            domains: [
                "18comic.vip",
                "18comic.org",
                "18comic.ink",
                "jmcomicgo.org",
                "cdnutc.club",
                "cdngwc.club",
            ],
            linkToId: (url) => {
                const match = String(url).match(/\/(?:album|photo)\/(\d+)/) || String(url).match(/[?&]id=(\d+)/)
                return match ? match[1] : null
            },
        },

        idMatch: "^(?:[Jj][Mm])?\\d{4,}$",

        onClickTag: (namespace, tag) => {
            // 编号只是展示信息，点击不做搜索；长按可复制
            if (namespace === "编号") return null
            return { page: "search", attributes: { text: tag } }
        },

        enableTagsTranslate: true,
    }

    // ---------- 图片解密 ----------

    /**
     * 计算图片切割段数，规则与禁漫移动端一致：
     * - photoId < scrambleId：不切割
     * - photoId < 268850：固定 10 段
     * - 其余：MD5(photoId + 文件名) 末位字符取模后 * 2 + 2
     */
    _scrambleNumber(photoId, url, scrambleId) {
        if (!Number.isFinite(photoId) || photoId <= 0) return 0
        if (photoId < scrambleId) return 0
        if (photoId < 268850) return 10

        const fileName = this._fileName(url)
        const hash = this._md5Hex(`${photoId}${fileName}`)
        const modulo = photoId < 421926 ? 10 : 8
        const tail = hash.charCodeAt(hash.length - 1) % modulo
        return tail * 2 + 2
    }

    _fileName(url) {
        const clean = String(url).split("?")[0].split("#")[0]
        const base = clean.substring(clean.lastIndexOf("/") + 1)
        const dot = base.lastIndexOf(".")
        return dot > 0 ? base.substring(0, dot) : base
    }

    _imageConfig(url, number, usedHosts = []) {
        const config = { headers: this._imageHeaders() }

        if (number > 1 && !String(url).endsWith(".gif")) {
            config.modifyImage = this._modifyImageScript(number)
        }

        const nextUrl = this._fallbackImageUrl(url, usedHosts)
        if (nextUrl) {
            const nextHost = nextUrl.replace(/^https?:\/\/[^/]+/, "")
            config.onLoadFailed = () => this._imageConfig(nextUrl, number, usedHosts.concat(nextHost))
        }

        return config
    }

    /**
     * 当前图床失败时换一个未用过的备用图床
     */
    _fallbackImageUrl(url, usedHosts) {
        const currentHost = String(url).replace(/^https?:\/\//, "").split("/")[0]
        for (const host of JM.fallbackImageHosts) {
            const hostName = host.replace(/^https?:\/\//, "")
            if (hostName === currentHost || usedHosts.indexOf(hostName) !== -1) continue
            return String(url).replace(/^https?:\/\/[^/]+/, host)
        }
        return null
    }

    _modifyImageScript(number) {
        return `
            function modifyImage(image) {
                const num = ${number}
                let blockSize = Math.floor(image.height / num)
                let remainder = image.height % num
                let blocks = []
                for (let i = 0; i < num; i++) {
                    let start = i * blockSize
                    let end = start + blockSize + (i !== num - 1 ? 0 : remainder)
                    blocks.push({ start: start, end: end })
                }
                let res = Image.empty(image.width, image.height)
                let y = 0
                for (let i = blocks.length - 1; i >= 0; i--) {
                    let block = blocks[i]
                    let currentHeight = block.end - block.start
                    res.fillImageRangeAt(0, y, image, 0, block.start, image.width, currentHeight)
                    y += currentHeight
                }
                return res
            }
        `
    }

    /**
     * 获取章节的 scramble_id（缓存），失败时回退到默认值
     */
    async _getScrambleId(photoId) {
        if (Object.prototype.hasOwnProperty.call(this._scrambleCache, photoId)) {
            return this._scrambleCache[photoId]
        }

        const domains = this._candidateDomains().slice(0, 2)

        for (const domain of domains) {
            const time = Math.floor(Date.now() / 1000)
            try {
                const res = await Network.get(
                    `https://${domain}/chapter_view_template?id=${photoId}&mode=vertical&page=0&app_img_shunt=1&express=off&v=${time}`,
                    this._apiHeaders(time)
                )
                if (res && res.status === 200) {
                    const match = String(res.body).match(/var\s+scramble_id\s*=\s*(\d+)/)
                    if (match) {
                        const value = parseInt(match[1], 10)
                        this._scrambleCache[photoId] = value
                        return value
                    }
                }
            } catch (e) {
                // 换线路继续
            }
        }

        this._scrambleCache[photoId] = JM.defaultScrambleId
        return JM.defaultScrambleId
    }

    // ---------- 评论 HTML 清理 ----------

    _cleanHtml(html) {
        if (!html || typeof html !== "string") return ""
        const allowed = /<\/?(?:a|b|i|u|s|br|span|img)\b[^>]*>/gi
        return html
            .replace(allowed, (tag) => "\u0000" + tag + "\u0000")
            .replace(/<[^>]+>/g, "")
            .replace(/\u0000/g, "")
    }

    // ---------- 账号 ----------

    account = {
        login: async (account, pwd) => {
            const body = `username=${encodeURIComponent(account)}&password=${encodeURIComponent(pwd)}`
            const data = await this.post("/login", body)
            if (!data || !data.uid) {
                throw new Error((data && data.message) || "登录失败，请检查账号密码")
            }
            if (data.s) {
                const host = this._lastDomain || this.baseUrl.replace(/^https?:\/\//, "").split("/")[0]
                Network.setCookies(`https://${host}`, [new Cookie({ name: "AVS", value: String(data.s) })])
            }
            this.saveData("uid", String(data.uid))
            return "ok"
        },

        logout: () => {
            for (const domain of JM.apiDomains) {
                Network.deleteCookies(`https://${domain}`)
            }
            this.deleteData("uid")
        },

        // VeneraNext 的账号页会据此显示「Create Account」按钮，用系统浏览器打开禁漫官网注册页
        registerWebsite: "https://18comic.vip/signup",
    }

    // ---------- 每日签到 ----------

    async dailyCheckIn(isTask = false) {
        if (this._checkInRunning) return
        this._checkInRunning = true

        const showError = (message) => {
            if (!isTask) UI.showMessage(message)
            else console.log(message)
        }

        try {
            const now = new Date()
            const today = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`
            if (this.loadData("lastCheckInDate") === today) {
                if (!isTask) UI.showMessage("今天已经签到过了")
                return
            }
            if (!this.isLogged) {
                if (!isTask) showError("请先登录禁漫账号")
                return
            }

            const uid = this.loadData("uid")
            if (!uid) {
                if (!isTask) showError("登录状态异常，请重新登录")
                return
            }

            const record = await this.get(`/daily?user_id=${uid}`)
            if (!record || record.daily_id == null) {
                if (!isTask) showError("签到失败：未获取到签到信息")
                return
            }

            const result = await this.post("/daily_chk", `user_id=${uid}&daily_id=${record.daily_id}`)
            const message = Array.isArray(result)
                ? "签到成功"
                : (result && result.msg) || "签到成功"

            this.saveData("lastCheckInDate", today)
            if (!isTask) UI.showMessage(message)
        } catch (e) {
            const message = "签到失败: " + (e && e.message ? e.message : e)
            if (!isTask) UI.showMessage(message)
            console.log(message)
        } finally {
            this._checkInRunning = false
        }
    }

    // ---------- 设置 ----------

    settings = {
        refreshDomains: {
            title: "刷新域名列表",
            type: "callback",
            buttonText: "刷新",
            callback: () => this.refreshApiDomains(true),
        },
        refreshDomainsOnStart: {
            title: "启动时刷新域名列表",
            type: "switch",
            default: true,
        },
        apiDomain: {
            title: "API 线路",
            type: "select",
            options: [
                { value: "1" },
                { value: "2" },
                { value: "3" },
                { value: "4" },
                { value: "5" },
            ],
            default: "1",
        },
        imageStream: {
            title: "图片分流",
            type: "select",
            options: [
                { value: "1", text: "图源 1" },
                { value: "2", text: "图源 2" },
                { value: "3", text: "图源 3" },
                { value: "4", text: "图源 4" },
            ],
            default: "1",
        },
        refreshImageHost: {
            title: "刷新图片分流",
            type: "callback",
            buttonText: "刷新",
            callback: () => this.refreshImageHost(true),
        },
        registerLine: {
            title: "注册线路",
            type: "select",
            options: [
                { value: "intl", text: "国际线路 18comic.vip" },
                { value: "cn1", text: "内地线路 comic18j-momo.com" },
                { value: "cn2", text: "内地分流 comic18j-bubu.com" },
                { value: "cn3", text: "内地分流 comic18j-lulu.com" },
            ],
            default: "intl",
        },
        openRegister: {
            title: "打开注册页面",
            type: "callback",
            buttonText: "打开",
            callback: () => {
                const hosts = {
                    intl: "18comic.vip",
                    cn1: "comic18j-momo.com",
                    cn2: "comic18j-bubu.com",
                    cn3: "comic18j-lulu.com",
                }
                const host = hosts[this.loadSetting("registerLine")] || hosts.intl
                UI.launchUrl(`https://${host}/signup`)
            },
        },
        favoriteOrder: {
            title: "收藏夹排序",
            type: "select",
            options: [
                { value: "mr", text: "添加时间" },
                { value: "mp", text: "更新时间" },
            ],
            default: "mr",
        },
        dailyCheckInTask: {
            title: "每日自动签到",
            type: "switch",
            default: false,
        },
        dailyCheckIn: {
            title: "手动签到",
            type: "callback",
            buttonText: "签到",
            callback: () => this.dailyCheckIn(),
        },
    }

    translation = {
        "zh_CN": {
            "刷新域名列表": "刷新域名列表",
            "刷新": "刷新",
            "启动时刷新域名列表": "启动时刷新域名列表",
            "API 线路": "API 线路",
            "图片分流": "图片分流",
            "图源 1": "图源 1",
            "图源 2": "图源 2",
            "图源 3": "图源 3",
            "图源 4": "图源 4",
            "刷新图片分流": "刷新图片分流",
            "收藏夹排序": "收藏夹排序",
            "添加时间": "添加时间",
            "更新时间": "更新时间",
            "每日自动签到": "每日自动签到",
            "手动签到": "手动签到",
            "签到": "签到",
            "All": "全部",
            "编号": "编号",
            "注册线路": "注册线路",
            "国际线路 18comic.vip": "国际线路 18comic.vip",
            "内地线路 comic18j-momo.com": "内地线路 comic18j-momo.com",
            "内地分流 comic18j-bubu.com": "内地分流 comic18j-bubu.com",
            "内地分流 comic18j-lulu.com": "内地分流 comic18j-lulu.com",
            "打开注册页面": "打开注册页面",
            "打开": "打开",
            "Author": "作者",
            "Tag": "标签",
            "Work": "作品",
            "Actor": "角色",
            "View": "浏览量",
        },
        "zh_TW": {
            "刷新域名列表": "刷新網域列表",
            "刷新": "刷新",
            "启动时刷新域名列表": "啟動時刷新網域列表",
            "API 线路": "API 線路",
            "图片分流": "圖片分流",
            "图源 1": "圖源 1",
            "图源 2": "圖源 2",
            "图源 3": "圖源 3",
            "图源 4": "圖源 4",
            "刷新图片分流": "刷新圖片分流",
            "收藏夹排序": "收藏夾排序",
            "添加时间": "新增時間",
            "更新时间": "更新時間",
            "每日自动签到": "每日自動簽到",
            "手动签到": "手動簽到",
            "签到": "簽到",
            "All": "全部",
            "编号": "編號",
            "注册线路": "註冊線路",
            "国际线路 18comic.vip": "國際線路 18comic.vip",
            "内地线路 comic18j-momo.com": "內地線路 comic18j-momo.com",
            "内地分流 comic18j-bubu.com": "內地分流 comic18j-bubu.com",
            "内地分流 comic18j-lulu.com": "內地分流 comic18j-lulu.com",
            "打开注册页面": "開啟註冊頁面",
            "打开": "開啟",
            "Author": "作者",
            "Tag": "標籤",
            "Work": "作品",
            "Actor": "角色",
            "View": "瀏覽量",
        },
        "en": {
            "编号": "ID",
            "注册线路": "Registration line",
            "国际线路 18comic.vip": "International 18comic.vip",
            "内地线路 comic18j-momo.com": "Mainland comic18j-momo.com",
            "内地分流 comic18j-bubu.com": "Mainland comic18j-bubu.com",
            "内地分流 comic18j-lulu.com": "Mainland comic18j-lulu.com",
            "打开注册页面": "Open registration page",
            "打开": "Open",
        },
    }
}
