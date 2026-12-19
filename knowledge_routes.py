import sys
try:
    from flask import jsonify, request
except ImportError:
    jsonify = None
    request = None

try:
    from knowledge_service import knowledge_service
except Exception as _kb_err:
    knowledge_service = None
    print(f"[WARN] knowledge_service konnte nicht importiert werden: {_kb_err}", file=sys.stderr)

try:
    from research_service import research_service
except Exception as _res_err:
    research_service = None
    print(f"[WARN] research_service konnte nicht importiert werden: {_res_err}", file=sys.stderr)

_auth_check_fn = None
_get_user_fn = None


def _get_app_mod():
    return sys.modules.get("app")


def _is_authorized(section):
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_is_section_authorized"):
        auth_func = getattr(app_mod, "_is_section_authorized")
        if hasattr(auth_func, "assert_called") or _auth_check_fn is None or _auth_check_fn == auth_func:
            return auth_func(section)
    if _auth_check_fn is not None:
        return _auth_check_fn(section)
    return True


def _get_user():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "_get_current_user"):
        user_func = getattr(app_mod, "_get_current_user")
        if hasattr(user_func, "assert_called") or _get_user_fn is None or _get_user_fn == user_func:
            return user_func()
    if _get_user_fn is not None:
        return _get_user_fn()
    return None


def _get_knowledge_service():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "knowledge_service"):
        return app_mod.knowledge_service
    return knowledge_service


def _get_research_service():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "research_service"):
        return app_mod.research_service
    return research_service


def _get_request():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "request"):
        return app_mod.request
    return request


def _get_jsonify():
    app_mod = _get_app_mod()
    if app_mod and hasattr(app_mod, "jsonify"):
        return app_mod.jsonify
    return jsonify


# ---------------------------------------------------------------------------
# Knowledge Base Endpoints
# ---------------------------------------------------------------------------
def api_knowledge_list():
    _json = _get_jsonify()
    if not _is_authorized("knowledge"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Wissen nicht berechtigt"}), 403
    svc = _get_knowledge_service()
    if not svc:
        return _json([])
    req = _get_request()
    category = req.args.get("category")
    tag = req.args.get("tag")
    query = req.args.get("q") or req.args.get("query")
    limit = int(req.args.get("limit", 100))
    offset = int(req.args.get("offset", 0))
    articles = svc.list_articles(category=category, tag=tag, query=query, limit=limit, offset=offset)
    return _json(articles)


def api_knowledge_stats():
    _json = _get_jsonify()
    if not _is_authorized("knowledge"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Wissen nicht berechtigt"}), 403
    svc = _get_knowledge_service()
    if not svc:
        return _json({"total": 0, "by_category": {}})
    return _json(svc.get_stats())


def api_knowledge_detail(article_id):
    _json = _get_jsonify()
    if not _is_authorized("knowledge"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Wissen nicht berechtigt"}), 403
    svc = _get_knowledge_service()
    if not svc:
        return _json({"error": "Knowledge Service nicht verfügbar"}), 503
    article = svc.get_article(article_id)
    if not article:
        return _json({"error": "Wissensartikel nicht gefunden"}), 404
    return _json(article)


def api_knowledge_create():
    _json = _get_jsonify()
    if not _is_authorized("knowledge"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Wissen nicht berechtigt"}), 403
    svc = _get_knowledge_service()
    if not svc:
        return _json({"success": False, "error": "Knowledge Service nicht verfügbar"}), 503
    req = _get_request()
    data = req.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return _json({"success": False, "error": "Titel ist erforderlich"}), 400
    content = (data.get("content") or "").strip()
    if not content:
        return _json({"success": False, "error": "Inhalt ist erforderlich"}), 400
    category = (data.get("category") or "allgemein").strip().lower()
    tags = data.get("tags") or []
    user = _get_user()
    author = data.get("author") or (user.get("username") if user else "bot") or "bot"
    summary = (data.get("summary") or "").strip()
    metadata = data.get("metadata") or {}
    article_id = data.get("id")

    try:
        art = svc.create_article(
            title=title,
            content=content,
            category=category,
            tags=tags,
            author=author,
            summary=summary,
            metadata=metadata,
            article_id=article_id,
        )
        return _json({"success": True, "article": art}), 201
    except Exception as e:
        return _json({"success": False, "error": str(e)}), 500


def api_knowledge_update(article_id):
    _json = _get_jsonify()
    if not _is_authorized("knowledge"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Wissen nicht berechtigt"}), 403
    svc = _get_knowledge_service()
    if not svc:
        return _json({"success": False, "error": "Knowledge Service nicht verfügbar"}), 503
    req = _get_request()
    data = req.get_json(silent=True) or {}
    art = svc.update_article(
        article_id=article_id,
        title=data.get("title"),
        content=data.get("content"),
        category=data.get("category"),
        tags=data.get("tags"),
        author=data.get("author"),
        summary=data.get("summary"),
        metadata=data.get("metadata"),
    )
    if not art:
        return _json({"success": False, "error": "Wissensartikel nicht gefunden"}), 404
    return _json({"success": True, "article": art})


def api_knowledge_delete(article_id):
    _json = _get_jsonify()
    if not _is_authorized("knowledge"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Wissen nicht berechtigt"}), 403
    svc = _get_knowledge_service()
    if not svc:
        return _json({"success": False, "error": "Knowledge Service nicht verfügbar"}), 503
    deleted = svc.delete_article(article_id)
    if not deleted:
        return _json({"success": False, "error": "Wissensartikel nicht gefunden"}), 404
    return _json({"success": True, "deleted": article_id})


# ---------------------------------------------------------------------------
# Research Endpoints
# ---------------------------------------------------------------------------
def api_research_list():
    _json = _get_jsonify()
    if not _is_authorized("research"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Research nicht berechtigt"}), 403
    svc = _get_research_service()
    if not svc:
        return _json([])
    req = _get_request()
    status = req.args.get("status")
    tag = req.args.get("tag")
    query = req.args.get("q") or req.args.get("query")
    limit = int(req.args.get("limit", 100))
    offset = int(req.args.get("offset", 0))
    reports = svc.list_reports(status=status, tag=tag, query=query, limit=limit, offset=offset)
    return _json(reports)


def api_research_stats():
    _json = _get_jsonify()
    if not _is_authorized("research"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Research nicht berechtigt"}), 403
    svc = _get_research_service()
    if not svc:
        return _json({"total": 0, "by_status": {}})
    return _json(svc.get_stats())


def api_research_detail(report_id):
    _json = _get_jsonify()
    if not _is_authorized("research"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Research nicht berechtigt"}), 403
    svc = _get_research_service()
    if not svc:
        return _json({"error": "Research Service nicht verfügbar"}), 503
    report = svc.get_report(report_id)
    if not report:
        return _json({"error": "Recherche-Bericht nicht gefunden"}), 404
    return _json(report)


def api_research_create():
    _json = _get_jsonify()
    if not _is_authorized("research"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Research nicht berechtigt"}), 403
    svc = _get_research_service()
    if not svc:
        return _json({"success": False, "error": "Research Service nicht verfügbar"}), 503
    req = _get_request()
    data = req.get_json(silent=True) or {}
    title = (data.get("title") or "").strip()
    if not title:
        return _json({"success": False, "error": "Titel ist erforderlich"}), 400

    action = (data.get("action") or "").strip().lower()
    if action == "trigger":
        topic = (data.get("topic") or "").strip()
        tags = data.get("tags") or []
        notes = (data.get("notes") or "").strip()
        rep = svc.trigger_research_task(title=title, topic=topic, tags=tags, notes=notes)
        return _json({"success": True, "report": rep}), 201

    content = (data.get("content") or "").strip()
    status = (data.get("status") or "completed").strip().lower()
    topic = (data.get("topic") or "").strip()
    tags = data.get("tags") or []
    user = _get_user()
    author = data.get("author") or (user.get("username") if user else "researcher") or "researcher"
    summary = (data.get("summary") or "").strip()
    key_takeaways = data.get("key_takeaways") or []
    sources = data.get("sources") or []
    structured_data = data.get("structured_data") or {}
    report_id = data.get("id")

    try:
        rep = svc.create_report(
            title=title,
            content=content,
            status=status,
            topic=topic,
            tags=tags,
            author=author,
            summary=summary,
            key_takeaways=key_takeaways,
            sources=sources,
            structured_data=structured_data,
            report_id=report_id,
        )
        return _json({"success": True, "report": rep}), 201
    except Exception as e:
        return _json({"success": False, "error": str(e)}), 500


def api_research_update(report_id):
    _json = _get_jsonify()
    if not _is_authorized("research"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Research nicht berechtigt"}), 403
    svc = _get_research_service()
    if not svc:
        return _json({"success": False, "error": "Research Service nicht verfügbar"}), 503
    req = _get_request()
    data = req.get_json(silent=True) or {}
    rep = svc.update_report(
        report_id=report_id,
        title=data.get("title"),
        content=data.get("content"),
        status=data.get("status"),
        topic=data.get("topic"),
        tags=data.get("tags"),
        author=data.get("author"),
        summary=data.get("summary"),
        key_takeaways=data.get("key_takeaways"),
        sources=data.get("sources"),
        structured_data=data.get("structured_data"),
    )
    if not rep:
        return _json({"success": False, "error": "Recherche-Bericht nicht gefunden"}), 404
    return _json({"success": True, "report": rep})


def api_research_delete(report_id):
    _json = _get_jsonify()
    if not _is_authorized("research"):
        return _json({"success": False, "error": "LCARS Zugriff verweigert: Sektion Research nicht berechtigt"}), 403
    svc = _get_research_service()
    if not svc:
        return _json({"success": False, "error": "Research Service nicht verfügbar"}), 503
    deleted = svc.delete_report(report_id)
    if not deleted:
        return _json({"success": False, "error": "Recherche-Bericht nicht gefunden"}), 404
    return _json({"success": True, "deleted": report_id})


# ---------------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------------
def register_knowledge_routes(app, auth_check_fn=None, get_user_fn=None):
    global _auth_check_fn, _get_user_fn
    if auth_check_fn is not None:
        _auth_check_fn = auth_check_fn
    if get_user_fn is not None:
        _get_user_fn = get_user_fn

    # Knowledge
    app.add_url_rule(
        "/api/knowledge",
        endpoint="api_knowledge_list",
        view_func=api_knowledge_list,
        methods=["GET"],
    )
    app.add_url_rule(
        "/api/knowledge/stats",
        endpoint="api_knowledge_stats",
        view_func=api_knowledge_stats,
        methods=["GET"],
    )
    app.add_url_rule(
        "/api/knowledge/<article_id>",
        endpoint="api_knowledge_detail",
        view_func=api_knowledge_detail,
        methods=["GET"],
    )
    app.add_url_rule(
        "/api/knowledge",
        endpoint="api_knowledge_create",
        view_func=api_knowledge_create,
        methods=["POST"],
    )
    app.add_url_rule(
        "/api/knowledge/<article_id>",
        endpoint="api_knowledge_update",
        view_func=api_knowledge_update,
        methods=["PUT"],
    )
    app.add_url_rule(
        "/api/knowledge/<article_id>",
        endpoint="api_knowledge_delete",
        view_func=api_knowledge_delete,
        methods=["DELETE"],
    )

    # Research
    app.add_url_rule(
        "/api/research",
        endpoint="api_research_list",
        view_func=api_research_list,
        methods=["GET"],
    )
    app.add_url_rule(
        "/api/research/stats",
        endpoint="api_research_stats",
        view_func=api_research_stats,
        methods=["GET"],
    )
    app.add_url_rule(
        "/api/research/<report_id>",
        endpoint="api_research_detail",
        view_func=api_research_detail,
        methods=["GET"],
    )
    app.add_url_rule(
        "/api/research",
        endpoint="api_research_create",
        view_func=api_research_create,
        methods=["POST"],
    )
    app.add_url_rule(
        "/api/research/<report_id>",
        endpoint="api_research_update",
        view_func=api_research_update,
        methods=["PUT"],
    )
    app.add_url_rule(
        "/api/research/<report_id>",
        endpoint="api_research_delete",
        view_func=api_research_delete,
        methods=["DELETE"],
    )
