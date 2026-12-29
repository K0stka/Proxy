-- Replaces only default error pages and empty error bodies sent by a website backend
-- with the shared page. Every other backend response passes through unchanged.
-- Loaded as both the header and the body filter of a proxied location. Errors NGINX
-- generates itself never reach this file: error_page redirects them elsewhere.
local limit = 4096 -- Default pages are far smaller; larger responses are never held.
local codes = { [404] = true, [500] = true, [502] = true, [504] = true }

local function read_page(path)
  local cache = package.loaded.proxy_error_pages
  if not cache then
    cache = {}
    package.loaded.proxy_error_pages = cache
  end
  if not cache[path] then
    local file = io.open(path, "rb")
    if not file then return end
    cache[path] = file:read("*a")
    file:close()
  end
  return cache[path]
end

local function starts_like_default(text)
  text = text:gsub("^%s+", "")
  for _, start in ipairs({ "<html>", "<!DOCTYPE HTML PUBLIC" }) do
    local length = math.min(#text, #start)
    if text:sub(1, length) == start:sub(1, length) then return true end
  end
  return false
end

-- The whole document must match, so a custom page that merely mentions a server passes.
local function default_page(text, code)
  text = text:gsub("<!%-%- a padding to disable MSIE and Chrome friendly error page %-%->", "")
  text = text:gsub("%s+", " "):gsub("> <", "><"):gsub("^ ", ""):gsub(" $", "")
  for _, server in ipairs({ "nginx", "openresty" }) do
    if text:find("^<html><head><title>" .. code .. " [^<]*</title></head><body[^<>]*>" ..
        "<center><h1>" .. code .. " [^<]*</h1></center><hr><center>" .. server ..
        "[^<]*</center></body></html>$") then return true end
  end
  -- Apache 2.4 releases differ only in the document type.
  local body = text:match('^<!DOCTYPE HTML PUBLIC "%-//IETF//DTD HTML 2%.0//EN">(.*)$')
    or text:match('^<!DOCTYPE HTML PUBLIC "%-//W3C//DTD HTML 4%.01//EN" ' ..
      '"http://www%.w3%.org/TR/html4/strict%.dtd">(.*)$')
  local rest = body and body:match("^ ?<html><head><title>" .. code ..
    " [^<]*</title></head><body><h1>[^<]*</h1>(.*)</body></html>$")
  if not rest then return false end
  rest = rest:gsub("<br ?/?>", ""):gsub("<p>[^<]*</p>", ""):gsub("<hr><address>Apache[^<]*</address>", "")
  return rest:find("^ *$") ~= nil
end

if ngx.get_phase() == "header_filter" then
  local status = ngx.status
  if not codes[status] then return end
  local encoding = ngx.header["Content-Encoding"]
  if encoding and encoding ~= "identity" then return end
  local content_type = ngx.header["Content-Type"]
  if type(content_type) == "table" then return end
  local media = content_type and content_type:lower():match("^%s*([^;%s]*)")
  local length = tonumber(ngx.header["Content-Length"])
  local empty = length == 0
  -- Without a body to inspect (HEAD), only a declared empty response is replaced.
  if not empty then
    if ngx.req.get_method() == "HEAD" or (length and length > limit) then return end
    -- A missing type is left alone either way: browsers recognize the page, unless told
    -- not to sniff, in which case the response is not touched at all.
    if media ~= "text/html" and (length or media or ngx.header["X-Content-Type-Options"]) then return end
  end
  local page = read_page(ngx.var.proxy_error_pages .. "/error-" .. status .. ".html")
  if not page then return end
  if empty then
    ngx.header["Content-Type"] = "text/html; charset=utf-8"
    ngx.header["Content-Length"] = #page
    ngx.header["X-Content-Type-Options"] = "nosniff"
    for _, name in ipairs({ "ETag", "Last-Modified", "Accept-Ranges", "Content-Disposition",
      "Content-Security-Policy" }) do ngx.header[name] = nil end
    ngx.ctx.error_page = { replacement = page }
  else
    -- The decision needs the body, so the length cannot be promised in advance.
    ngx.header["Content-Length"] = nil
    ngx.ctx.error_page = { page = page, code = status, held = "" }
  end
  return
end

local state = ngx.ctx.error_page
if not state then return end
local chunk, last = ngx.arg[1], ngx.arg[2]
if state.replacement then
  ngx.arg[1] = (last and ngx.req.get_method() ~= "HEAD") and state.replacement or nil
  return
end
local held = state.held .. chunk
if #held > limit or not starts_like_default(held) then
  ngx.arg[1] = held
  ngx.ctx.error_page = nil
elseif not last then
  state.held = held
  ngx.arg[1] = nil
else
  local replace = held == "" or default_page(held, state.code)
  ngx.arg[1] = replace and state.page or held
  ngx.ctx.error_page = nil
end
