local M = {}
local api = vim.api

local function scalar(text)
  text = vim.trim(text)
  if text:sub(1, 1) == '"' then
    local ok, value = pcall(vim.json.decode, text)
    if ok and type(value) == 'string' then return value end
  end
  local single = text:match("^'(.*)'$")
  return single and single:gsub("''", "'") or text
end

local tag_groups, tag_names = {}, {}
local function tag_group(name)
  local group = tag_groups[name]
  if not group then
    group = 'BlogTag' .. (#tag_names + 1)
    tag_names[#tag_names+1], tag_groups[name] = name, group
    api.nvim_set_hl(0, group, {fg='#bec4d0', underline=true})
  end
  return group
end

function M.tag_name(id) return tag_names[id] end

local function tag_slug(name)
  return vim.fn.tolower(name):gsub('[^%w]+', '-'):gsub('^%-+', ''):gsub('%-+$', '')
end

function M.tag_page(name)
  local slug = name and tag_slug(name) or ''
  if slug == '' then return end
  local path = 'tags/' .. slug .. '.md'
  if vim.uv.fs_stat('/nvim/pages/' .. path) or vim.uv.fs_lstat(vim.env.HOME .. '/' .. path) then
    return path, '/tags/' .. slug .. '/'
  end
end

local function front_matter(lines, last)
  local fields, tags, key = {}, {}, nil
  local function tag(value, row, start)
    local first, final = value:find('%S.*%S')
    if not first then first, final = value:find('%S') end
    if not first then return end
    local name = scalar(value:sub(first, final))
    if name ~= '' then tags[#tags+1] = {name=name, row=row, first=start+first-2, last=start+final-1} end
  end
  local function inline_tags(text, row, start)
    local first, quote, at = 1, nil, 1
    while at <= #text do
      local char = text:sub(at, at)
      if quote then
        if (quote == '"' and char == '\\') or (quote == "'" and text:sub(at, at+1) == "''") then at = at + 1
        elseif char == quote then quote = nil end
      elseif char == ',' then
        tag(text:sub(first, at-1), row, start+first-1)
        first = at + 1
      elseif (char == '"' or char == "'") and not text:sub(first, at-1):find('%S') then quote = char end
      at = at + 1
    end
    tag(text:sub(first), row, start+first-1)
  end
  for row = 2, last - 1 do
    local field, start, value = lines[row]:match('^([%w_]+):%s*()(.-)%s*$')
    if field then
      key = field
      if field == 'tags' then
        if value:match('^%[.*%]$') then
          inline_tags(value:sub(2, -2), row, start+1)
        else tag(value, row, start) end
      elseif value ~= '' then fields[field] = scalar(value) end
    elseif key == 'tags' then
      local pos, item = lines[row]:match('^%s*%-%s+()(.+)$')
      if pos then tag(item, row, pos) end
    end
  end
  return fields, tags
end

local months = {
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
}

-- Read calendar fields directly so a timezone conversion cannot change the day.
local function calendar_date(value)
  if not value then return end
  local year, month, day = value:match('^(%d%d%d%d)%-(%d%d)%-(%d%d)$')
  if not year then
    year, month, day = value:match('^(%d%d%d%d)%-(%d%d)%-(%d%d)[Tt ]%d%d:')
  end
  local name = year and months[tonumber(month)]
  if not name or tonumber(day) < 1 or tonumber(day) > 31 then return value end
  return string.format('%s %d, %s', name, tonumber(day), year)
end

local function period(fields, kind)
  local date, last = fields.date, fields['until']
  local from = kind == 'project' and date and date:match('^%d%d%d%d')
  if from then
    local to = last and last:match('^%d%d%d%d')
    if not to then return 'Since ' .. from end
    return to == from and ('Active in ' .. from) or ('Active between ' .. from .. ' and ' .. to)
  end
  if date and last then return calendar_date(date) .. ' – ' .. calendar_date(last) end
  return calendar_date(date)
end

local function header_parts(fields, tags, article)
  local parts = {}
  local function add(value, group)
    if value and value ~= '' then table.insert(parts, {value, group}) end
  end
  local kind = article and article.kind or fields.category
  add(period(fields, kind), 'Comment')
  add(fields.timeToWatch and fields.timeToWatch .. ' min watch', 'Comment')
  for _, item in ipairs(tags) do add('#' .. item.name, tag_group(item.name)) end
  return parts
end

local function yaml_end(line)
  return line:match('^%-%-%-%s*$') or line:match('^%.%.%.%s*$')
end

local documents = {}
local definition_ns = api.nvim_create_namespace('blog.reference-definitions')

local function heading_at(lines, row, line)
  local hashes = line:match('^ ? ? ?(#+)%s')
  if hashes and #hashes <= 6 then
    return #hashes, vim.trim(line:gsub('^%s*#+%s*', ''):gsub('%s+#+%s*$', ''))
  end
  local underline = lines[row + 1]
  if not underline or not underline:match('^ ? ? ?[=-]+%s*$') then return end
  local title = line:match('^ ? ? ?(%S.*)')
  if not title or title:match('^[-*+#>`~]') or title:match('^%d+[.)]%s') then return end
  if underline:match('^ ? ? ?=+%s*$') then return 1, vim.trim(title) end
  if underline:match('^ ? ? ?%-+%s*$') then return 2, vim.trim(title) end
end

local function article_edges(lines, head_last, definitions)
  local first = head_last + 1
  while lines[first] and lines[first]:match('^%s*$') do first = first + 1 end
  local ref, blanks = #definitions, {}
  for row = #lines, first, -1 do
    if definitions[ref] == row then ref = ref - 1
    elseif lines[row]:match('^%s*$') then blanks[#blanks+1] = row
    else return {first=first, last=row, trailing=blanks} end
  end
end

local function parse_document(lines, article)
  local anchors, fenced, definitions, definition_rows, sections = {}, {}, {}, {}, {}
  local yaml_last, fence
  if lines[1] and lines[1]:match('^%-%-%-%s*$') then
    for row = 2, #lines do
      if yaml_end(lines[row]) then yaml_last = row; break end
    end
  end
  local fields, tags = {}, {}
  if yaml_last then fields, tags = front_matter(lines, yaml_last) end
  -- The header stands for the first source rows: the front matter, and the
  -- heading that opens a document whose front matter has no title.
  local doc_title, head_last, opened = fields.title, yaml_last or 0, false
  for row = (yaml_last or 0) + 1, #lines do
    local line = lines[row]
    if fence then
      fenced[row] = true
      local closing = line:match('^ ? ? ?([`~]+)%s*$')
      if closing and #closing >= #fence and closing:match('^' .. fence:sub(1, 1) .. '+$') then fence = nil end
    else
      local level, title = heading_at(lines, row, line)
      local marker = line:match('^ ? ? ?(```+)') or line:match('^ ? ? ?(~~~+)')
      if level then
        if level == 1 and not opened and not doc_title then
          doc_title, head_last = title, line:match('^ ? ? ?#') and row or row + 1
        end
        local id = vim.fn.tolower(title):gsub('%[(.-)%]%b()', '%1'):gsub('[%p]', function(c)
          return (c == '-' or c == '_') and c or ''
        end):gsub('%s+', '-')
        local base, n = id, 0
        while anchors[id] do n = n + 1; id = base .. '-' .. n end
        anchors[id] = row
        -- The header already carries the heading that opens the document.
        if row > head_last then sections[#sections+1] = {level=level, title=title, id=id, row=row} end
      elseif marker then
        fenced[row], fence = true, marker
      else
        local name, url = line:match('^ ? ? ?%[([^%]]+)%]:%s*<?([^%s>]+)')
        if name then
          definitions[name:lower()] = url
          table.insert(definition_rows, row)
        end
      end
    end
    if line:find('%S') then opened = true end
  end
  return {yaml_last=yaml_last, head_last=head_last, anchors=anchors, sections=sections, fenced=fenced, title=doc_title,
    metadata=header_parts(fields, tags, article), tags=tags, definitions=definitions, definition_rows=definition_rows,
    edges=article_edges(lines, head_last, definition_rows)}
end

local function document(buf)
  buf = buf or api.nvim_get_current_buf()
  local tick = api.nvim_buf_get_changedtick(buf)
  local cache = documents[buf]
  if not cache or cache.tick ~= tick then
    cache = parse_document(api.nvim_buf_get_lines(buf, 0, -1, false), vim.b[buf].blog_article)
    cache.tick = tick
    documents[buf] = cache
  end
  return cache
end

-- The source row of the first block below the header.
function M.first_row(buf)
  local edges = vim.bo[buf].filetype == 'markdown' and document(buf).edges
  return edges and edges.first
end

function M.file_tags(path)
  local tags, buf = {}, vim.fn.bufnr(path)
  if buf >= 0 and api.nvim_buf_is_loaded(buf) then tags = document(buf).tags
  else
    local file = io.open(path, 'r')
    if not file then return {} end
    local first = file:read('*l')
    if first and first:match('^%-%-%-%s*$') then
      local header = {first}
      for line in file:lines() do
        header[#header+1] = line
        if yaml_end(line) then
          local _, items = front_matter(header, #header)
          tags = items
          break
        end
      end
    end
    file:close()
  end
  local names = {}
  for _, item in ipairs(tags) do names[vim.fn.tolower(item.name)] = true end
  return names
end

function M.tag_at(row, col)
  for _, item in ipairs(document().tags) do
    if item.row == row and col >= item.first and col < item.last then return item.name end
  end
end

function M.wrap_parts(parts, width, gap)
  local rows, row, used = {}, {}, 0
  local function finish()
    if #row > 0 then rows[#rows+1] = row end
    row, used = {}, 0
  end
  local function put(text, group)
    local previous = row[#row]
    if previous and previous[2] == group then previous[1] = previous[1] .. text
    else row[#row+1] = {text, group} end
    used = used + vim.fn.strdisplaywidth(text)
  end
  for _, part in ipairs(parts) do
    local gap_width = gap
    for word in part[1]:gmatch('%S+') do
      local size = vim.fn.strdisplaywidth(word)
      if used > 0 and used + gap_width + size > width then finish() end
      if size > width then
        -- A long identifier or tag may have no word boundary, particularly on phones.
        for _, char in ipairs(vim.fn.split(word, [[\zs]])) do
          if used > 0 and used + vim.fn.strdisplaywidth(char) > width then finish() end
          put(char, part[2])
        end
      else
        if used > 0 then put(string.rep(' ', gap_width), row[#row][2] == part[2] and part[2] or 'Normal') end
        put(word, part[2])
      end
      gap_width = 1
    end
  end
  finish()
  return rows
end

local function summary(buf, doc, width, matched_tag, preview)
  doc.summaries = doc.summaries or {}
  local cache_key = preview and -width or width
  if not matched_tag and doc.summaries[cache_key] then return doc.summaries[cache_key] end
  -- A document without a title of its own is known by its file name.
  local name = vim.fn.fnamemodify(api.nvim_buf_get_name(buf), ':t')
  local title_width = preview and width or math.max(1, math.floor(width * 0.8))
  local rows = M.wrap_parts({{doc.title or (name ~= '' and name or '[No Name]'), 'Title'}}, title_width, 1)
  table.insert(rows, 1, {})
  local metadata = doc.metadata
  if not preview and width >= 60 and #metadata > 0 then rows[#rows+1] = {} end
  if matched_tag then
    metadata = vim.tbl_map(function(part)
      local label = part[1]
      if label:sub(1, 1) == '#' and vim.fn.tolower(label:sub(2)) == matched_tag then
        return {label, 'TelescopeMatching'}
      end
      return part
    end, metadata)
  end
  vim.list_extend(rows, M.wrap_parts(metadata, width, 2))
  rows[#rows+1] = {{string.rep('─', width), 'BlogArticleRule'}}
  if not matched_tag then doc.summaries[cache_key] = rows end
  return rows
end

local function reading_width(win)
  local info = vim.fn.getwininfo(win)[1]
  return math.max(1, info.width - info.textoff)
end

-- Leave room for the split separator and two rows of editable text.
local function header_height(rows, total_height)
  return math.min(rows, math.max(1, total_height - 3))
end

function M.outline_top(win, total_height)
  if total_height < 4 then return 0 end
  local buf = api.nvim_win_get_buf(win)
  local rows = summary(buf, document(buf), reading_width(win))
  return header_height(#rows, total_height) + 1
end

local contexts, pending = {}, {}
local composing = 0
local settlers = {}
local context_ns = api.nvim_create_namespace('blog.pinned-headings')

-- Rows that arrive after the text, such as those of an image, would move it.
-- Lay them out before delivering a frame.
function M.before_paint(settle) settlers[#settlers+1] = settle end
local function settle()
  for _, callback in ipairs(settlers) do callback() end
end
M.settle = settle

function M.context_owner_at(row, col)
  if not next(contexts) then return end
  local tab = api.nvim_get_current_tabpage()
  for owner, state in pairs(contexts) do
    if api.nvim_win_is_valid(state.win) and api.nvim_win_get_tabpage(state.win) == tab then
      local r = vim.fn.getwininfo(state.win)[1]
      if row >= r.winrow - 1 and row < r.winrow + r.height
          and col >= r.wincol - 1 and col < r.wincol - 1 + r.width then
        -- Let Neovim hit-test floating pickers covering this header.
        for _, win in ipairs(api.nvim_tabpage_list_wins(tab)) do
          local config = api.nvim_win_get_config(win)
          if config.relative ~= '' and config.mouse then return end
        end
        return owner
      end
    end
  end
end

function M.close_context(owner)
  local state = contexts[owner]
  contexts[owner] = nil
  if state and api.nvim_win_is_valid(state.win) then
    api.nvim_win_close(state.win, true)
    if composing == 0 then settle(); vim.cmd('redraw') end
  end
end

local function new_context(owner)
  local buf = api.nvim_create_buf(false, true)
  vim.b[buf].blog_header_owner = owner
  vim.bo[buf].bufhidden = 'wipe'
  local win = api.nvim_open_win(buf, false, {win=owner, split='above', height=1,
    focusable=false, mouse=false, style='minimal', noautocmd=true})
  vim.wo[win].winfixheight = true
  vim.wo[win].wrap = false
  vim.wo[win].winbar = ''
  vim.wo[win].winhighlight = 'Normal:Normal,NormalNC:Normal,WinSeparator:Normal'
  api.nvim_win_call(win, function() vim.opt_local.fillchars:append({horiz=' '}) end)
  contexts[owner] = {win=win, buf=buf}
  return contexts[owner]
end

local function update_context(owner)
  local state = contexts[owner]
  if not api.nvim_win_is_valid(owner) then M.close_context(owner); return end
  if api.nvim_win_get_tabpage(owner) ~= api.nvim_get_current_tabpage() then return end
  local buf = api.nvim_win_get_buf(owner)
  if vim.bo[buf].filetype ~= 'markdown' or vim.b[buf].blog_editing_source or api.nvim_win_get_config(owner).relative ~= '' then
    M.close_context(owner)
    return
  end
  -- The header has a single, stationary home in the reading split. Its
  -- preview in Telescope uses virtual rows inside the preview window instead.
  local doc, info = document(buf), vim.fn.getwininfo(owner)[1]
  local view
  if not state or not api.nvim_win_is_valid(state.win) then
    if info.height < 4 then return end
    view = api.nvim_win_call(owner, vim.fn.winsaveview)
    state = new_context(owner)
    info = vim.fn.getwininfo(owner)[1]
  end
  local rect = vim.fn.getwininfo(state.win)[1]
  local indent = math.max(0, info.wincol - rect.wincol + info.textoff)
  local width = math.max(1, math.min(info.width - info.textoff, rect.width - indent))
  local total_height = rect.height + info.height + 1
  if state.doc == doc and state.width == width and state.indent == indent
      and rect.height == header_height(state.rows, total_height) then return end
  local rows = summary(buf, doc, width)
  local text, highlights = {}, {}
  for line, chunks in ipairs(rows) do
    local parts, col = {string.rep(' ', indent)}, indent
    for _, chunk in ipairs(chunks) do
      local value, group = chunk[1], chunk[2]
      local url
      if group == 'Title' then
        -- Reserve the full text column for the proportional, read-only title.
        value = value .. string.rep(' ', width - vim.fn.strdisplaywidth(value))
        group = 'BlogArticleTitle'
      else
        local tag_id = tonumber(group:match('^BlogTag(%d+)$'))
        if tag_id then
          local _, page_url = M.tag_page(tag_names[tag_id])
          url = page_url
        end
      end
      parts[#parts+1] = value
      highlights[#highlights+1] = {line-1,col,col+#value,group,url}
      col = col + #value
    end
    text[line] = table.concat(parts)
  end
  vim.bo[state.buf].modifiable = true
  api.nvim_buf_set_lines(state.buf, 0, -1, false, text)
  api.nvim_buf_clear_namespace(state.buf, context_ns, 0, -1)
  for _, mark in ipairs(highlights) do
    local opts = {end_col=mark[3], hl_group=mark[4]}
    if mark[5] then opts.url = mark[5] end
    api.nvim_buf_set_extmark(state.buf,context_ns,mark[1],mark[2],opts)
  end
  vim.bo[state.buf].modifiable = false
  local height = header_height(#rows, total_height)
  if height ~= rect.height then
    view = view or api.nvim_win_call(owner, vim.fn.winsaveview)
    api.nvim_win_set_height(state.win, height)
  end
  if view then api.nvim_win_call(owner, function() vim.fn.winrestview(view) end) end
  state.doc, state.indent, state.width, state.rows = doc, indent, width, #rows
  if composing == 0 then settle(); api.nvim__redraw({valid=true, cursor=true, flush=true}) end
end

-- Navigation replaces the text and rearranges the windows around it. Withhold
-- the header's own frames until both are final, then fit it to that layout.
function M.compose(change)
  composing = composing + 1
  local ok, err = pcall(change)
  composing = composing - 1
  if composing == 0 then
    for owner in pairs(contexts) do update_context(owner) end
    -- A window that was too short for a header may have room for one now.
    update_context(api.nvim_get_current_win())
  end
  if not ok then error(err, 0) end
end

local function queue_context(owner)
  if pending[owner] then return end
  pending[owner] = true
  vim.schedule(function()
    pending[owner] = nil
    update_context(owner)
  end)
end
api.nvim_create_autocmd('WinScrolled', {callback=function()
  for key, change in pairs(vim.v.event) do
    local win = tonumber(key)
    -- Commit the header in the scroll frame. Publishing an intermediate grid
    -- would briefly place links and images on the wrong row.
    if win and api.nvim_win_is_valid(win) then
      local owner = vim.b[api.nvim_win_get_buf(win)].blog_header_owner
      if owner then
        -- A floating picker owns native mouse hit testing. Keep the exposed
        -- header anchored if Neovim sends it a gesture outside the picker.
        if change.topline ~= 0 or change.leftcol ~= 0 then
          api.nvim_win_call(win, function()
            vim.fn.winrestview({lnum=1, col=0, topline=1, leftcol=0})
          end)
        end
        -- A closing neighbour can leave its rows to the header instead of the text.
        if change.height ~= 0 then update_context(owner) end
      else update_context(win) end
    end
  end
end})
-- The next article takes over the header split in the frame that shows its
-- text. Closing the split first would paint the body where the header was.
api.nvim_create_autocmd('BufWinEnter', {callback=function()
  update_context(api.nvim_get_current_win())
end})
api.nvim_create_autocmd({'TextChanged','InsertLeave'}, {callback=function(ev)
  if vim.bo[ev.buf].filetype ~= 'markdown' then return end
  for _, win in ipairs(vim.fn.win_findbuf(ev.buf)) do queue_context(win) end
end})
api.nvim_create_autocmd('WinClosed', {callback=function(ev)
  local owner = tonumber(ev.match)
  if contexts[owner] then queue_context(owner) end
end})

-- Reading hides whole source rows: those that the header stands for, the
-- line of a figure and the link definitions. Carry the cursor over them in
-- the direction it was going, so that every key press shows it somewhere.
local rested = {}
local function hidden(buf, row)
  for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, -1, {row-1, 0}, {row-1, 0}, {details=true})) do
    if mark[4].conceal_lines then return true end
  end
  return false
end
api.nvim_create_autocmd('CursorMoved', {group=api.nvim_create_augroup('BlogCursor', {}), callback=function(ev)
  if vim.bo[ev.buf].filetype ~= 'markdown' or vim.b[ev.buf].blog_editing_source then return end
  local win = api.nvim_get_current_win()
  if api.nvim_win_get_buf(win) ~= ev.buf or api.nvim_win_get_config(win).relative ~= '' then return end
  local cursor, count = api.nvim_win_get_cursor(win), api.nvim_buf_line_count(ev.buf)
  local function visible(from, step)
    local row = from
    while row >= 1 and row <= count and hidden(ev.buf, row) do row = row + step end
    return row >= 1 and row <= count and row
  end
  local step = (rested[win] or 0) > cursor[1] and -1 or 1
  -- Past the last visible row that way, the nearest one is behind.
  local row = visible(cursor[1], step) or visible(cursor[1], -step) or cursor[1]
  if row ~= cursor[1] then api.nvim_win_set_cursor(win, {row, cursor[2]}) end
  rested[win] = row
end})

local previews = {}

local function clear_preview(state)
  if state.buf and api.nvim_buf_is_valid(state.buf) then
    api.nvim_buf_clear_namespace(state.buf, state.ns, 0, -1)
  end
end

local function render_frontmatter(win, buf, doc, width)
  local state = previews[win]
  local tag = vim.w[win].blog_search_tag
  local pinned = api.nvim_win_get_config(win).relative == '' and (contexts[win] ~= nil or api.nvim_win_get_height(win) >= 4)
  if state and state.buf == buf and state.doc == doc and state.width == width and state.tag == tag and state.pinned == pinned
      and not vim.b[buf].blog_editing_source then return end
  if state then clear_preview(state) end
  if vim.b[buf].blog_editing_source then previews[win] = nil; return end
  if not state then
    state = {ns=api.nvim_create_namespace('blog.front-matter.' .. win)}
    api.nvim__ns_set(state.ns, {wins={win}})
    previews[win] = state
  end
  state.buf, state.doc, state.width, state.tag, state.pinned = buf, doc, width, tag, pinned
  if pinned then
    if doc.head_last > 0 then api.nvim_buf_set_extmark(buf, state.ns, 0, 0, {conceal_lines=''}) end
    local edges = doc.edges
    if edges then
      -- The split separator already supplies the row between the rule and body.
      for row = doc.head_last+1, edges.first-1 do
        api.nvim_buf_set_extmark(buf, state.ns, row-1, 0, {conceal_lines=''})
      end
      -- Keep the blank nearest the last paragraph, or supply one when the
      -- Markdown ends immediately. Link definitions remain concealed.
      for i = 1, #edges.trailing-1 do
        api.nvim_buf_set_extmark(buf, state.ns, edges.trailing[i]-1, 0, {conceal_lines=''})
      end
      if #edges.trailing == 0 then
        api.nvim_buf_set_extmark(buf, state.ns, edges.last-1, 0, {virt_lines={{{' ', 'Normal'}}}})
      end
    end
    return
  end
  -- Without a source row to stand on, the text starts the window.
  if doc.head_last == 0 then return end
  local rows = summary(buf, doc, width, tag, true)
  local below = {}
  for i = 2, #rows do below[#below+1] = rows[i] end
  api.nvim_buf_set_extmark(buf, state.ns, 0, 0, {
    end_col=#api.nvim_buf_get_lines(buf, 0, 1, false)[1], conceal='',
    virt_text=rows[1], virt_text_pos='inline', virt_lines=below, priority=200,
  })
end

function M.reflow_header(win)
  local state = previews[win]
  if state and state.buf == api.nvim_win_get_buf(win) then
    render_frontmatter(win, state.buf, state.doc, reading_width(win))
  end
end

function M.render()
  local win, buf = api.nvim_get_current_win(), api.nvim_get_current_buf()
  local doc = document(buf)
  if not vim.b[buf].blog_editing_source and not doc.preview then
    api.nvim_buf_clear_namespace(buf, definition_ns, 0, -1)
    for row = 2, doc.head_last do
      api.nvim_buf_set_extmark(buf, definition_ns, row-1, 0, {conceal_lines=''})
    end
    for _, row in ipairs(doc.definition_rows) do
      api.nvim_buf_set_extmark(buf, definition_ns, row-1, 0, {conceal_lines=''})
    end
    doc.preview = true
  end
  render_frontmatter(win, buf, doc, reading_width(win))
end

api.nvim_create_autocmd('WinResized', {callback=function()
  for _, win in ipairs(vim.v.event.windows) do
    if previews[win] and api.nvim_win_is_valid(win) then api.nvim_win_call(win, M.render) end
  end
end})
api.nvim_create_autocmd('WinClosed', {callback=function(event)
  local win = tonumber(event.match)
  rested[win] = nil
  if previews[win] then clear_preview(previews[win]); previews[win] = nil end
end})

function M.setup(preview)
  local buf = api.nvim_get_current_buf()
  M.render()
  if preview then return end
  local function refresh()
    for _, win in ipairs(vim.fn.win_findbuf(buf)) do
      api.nvim_win_call(win, M.render)
      update_context(win)
    end
  end
  api.nvim_create_autocmd('InsertEnter', {buffer=buf, callback=function()
    -- Revealing wrapped front matter can scroll the cursor while the header
    -- still occupies its split. Restore the view once those rows are free.
    local view = vim.fn.winsaveview()
    vim.b[buf].blog_editing_source = true
    api.nvim_buf_clear_namespace(buf, definition_ns, 0, -1)
    document(buf).preview = false
    refresh()
    vim.fn.winrestview(view)
  end})
  api.nvim_create_autocmd({'InsertLeave', 'TextChanged'}, {buffer=buf, callback=function()
    vim.b[buf].blog_editing_source = false
    refresh()
  end})
end

function M.forget(buf)
  documents[buf] = nil
end

-- The headings of a document, in reading order.
function M.sections(buf)
  return document(buf).sections
end

local section_target = api.nvim_create_namespace('blog_section_target')

function M.jump_to_heading(fragment)
  local id = fragment:gsub('^#', '')
  local row = document().anchors[id]
  if not row then
    if id == 'top' then
      vim.cmd('normal! gg0zt')
      local first = M.first_row(api.nvim_get_current_buf())
      if first then api.nvim_win_set_cursor(0, {first, 0}) end
      return 'BlogSectionTargetTop'
    end
    return false
  end
  local buf = api.nvim_get_current_buf()
  local group = 'BlogSectionTarget' .. buf .. '_' .. row
  -- The special color carries a group identity without changing the Markdown
  -- text color. Neovim projects its range through wraps and concealment.
  api.nvim_set_hl(0, group, {default=true, sp='#ffffff'})
  api.nvim_buf_set_extmark(buf, section_target, row-1, 0, {
    id=1, end_col=#vim.fn.getline(row), hl_group=group, hl_mode='combine',
  })
  require('blog.viewport').jump_to_row(row)
  return group
end

local function visit_links(line, doc, visit)
  local start = 1
  while true do
    local first, last = line:find('%b[]', start)
    if not first then return end
    local label = line:sub(first + 1, last - 1)
    local suffix = line:sub(last + 1)
    local destination = suffix:match('^%b()')
    local reference = suffix:match('^%b[]')
    local ending, target = last, nil
    if destination then
      target = destination:sub(2, -2):match('^<?([^%s>]+)')
      ending = last + #destination
    elseif suffix:sub(1, 1) ~= ':' or not line:sub(1, first - 1):match('^ ? ? ?$') then
      local id = reference and reference:sub(2, -2) or label
      target = doc.definitions[(id == '' and label or id):lower()]
      ending = last + #(reference or '')
    end
    if target and line:sub(first - 1, first - 1) ~= '!' and visit(first, last, ending, target) then return target end
    start = ending + 1
  end
end

local function prose_row(doc, row)
  return not doc.fenced[row] and row > (doc.yaml_last or 0)
end

function M.link_at(row, col)
  local doc = document()
  if not prose_row(doc, row) then return end
  local line = vim.fn.getline(row)
  return visit_links(line, doc, function(first, _, ending) return col >= first and col <= ending end)
end

-- Let Neovim project link labels through wrapping, concealment and floating
-- windows. The browser receives the resulting URL on the ordinary grid cells.
local link_namespace = api.nvim_create_namespace('blog_markdown_links')
api.nvim_set_decoration_provider(link_namespace, {
  on_win = function(_, _, buf) return vim.bo[buf].filetype == 'markdown' end,
  on_line = function(_, _, buf, row)
    local line = api.nvim_buf_get_lines(buf, row, row + 1, false)[1]
    if not line or not line:find('[', 1, true) then return end
    local doc = document(buf)
    if not prose_row(doc, row + 1) then return end
    visit_links(line, doc, function(first, last, ending, target)
      api.nvim_buf_set_extmark(buf, link_namespace, row, first, {
        end_col=last-1, url=target, ephemeral=true, hl_group='BlogReference', hl_mode='combine',
      })
      api.nvim_buf_set_extmark(buf, link_namespace, row, first-1, {
        end_col=first, conceal='', ephemeral=true,
      })
      api.nvim_buf_set_extmark(buf, link_namespace, row, last-1, {
        end_col=ending, conceal='', ephemeral=true,
      })
    end)
  end,
})

return M
