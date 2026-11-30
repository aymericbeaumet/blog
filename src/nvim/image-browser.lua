-- image.nvim stores an ordinary, persistent virtual-line extmark in each
-- buffer. Neovim composites those lines with text, folds, and floating windows
-- before the browser sees them. Scrolling requires no separate image messages.
local M = {}
local root = vim.env.HOME .. '/'
local api, channel, cell
local sources, buffers, slots = {}, {}, {}
local next_slot, scheduled = 0, false

local function buffer_name(buf)
  -- A Telescope preview stands for a file under another name.
  local preview = vim.b[buf].workspace_preview
  if preview then return root .. preview end
  local name = vim.api.nvim_buf_get_name(buf)
  local relative = require('blog_workspace').homepath(name)
  return relative and root .. relative or name
end

local function clear(buf)
  local entry = buffers[buf]
  if not entry then return end
  for _, img in pairs(entry.images) do img:clear() end
  buffers[buf] = nil
end

-- The private-use glyph of an image cell encodes its column and row.
local stride, tallest = 128, 48

local function refresh()
  scheduled = false
  local rooms = {}
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    local buf = vim.api.nvim_win_get_buf(win)
    if vim.api.nvim_win_get_config(win).relative == '' or vim.b[buf].workspace_preview then
      local info = vim.fn.getwininfo(win)[1]
      local room = rooms[buf] or {width=stride, height=tallest}
      -- A figure is centered in the text column and leaves room for prose. An image
      -- opened on its own takes the window, between a blank row and its name.
      local alone = sources[buffer_name(buf)] ~= nil
      room.width = math.max(1, math.min(room.width, alone and stride or 80, info.width - info.textoff))
      local limit = alone and info.height - 3 or tallest
      if not alone and vim.b[buf].workspace_preview then
        limit = math.min(14, math.floor(info.height * 0.45))
      end
      room.height = math.max(3, math.min(room.height, limit))
      rooms[buf] = room
    end
  end
  for buf, room in pairs(rooms) do
    local name = buffer_name(buf)
    local tick = vim.api.nvim_buf_get_changedtick(buf)
    local entry = buffers[buf]
    if vim.b[buf].blog_editing_source or (vim.bo[buf].filetype ~= 'markdown' and not sources[name]) then
      clear(buf)
    elseif not entry or entry.tick ~= tick or entry.width ~= room.width or entry.height ~= room.height
        or entry.cell ~= cell then
      local keep, occurrences = {}, {}
      local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
      local opening = require('blog.markdown').first_row(buf)
      local article = vim.b[buf].blog_article
      for index, line in ipairs(lines) do
        local label, ref = line:match('!%[([^%]]*)%]%(([^%)]+)%)')
        local path = sources[name] and index == 1 and name or
          (ref and vim.fn.simplify(vim.fn.fnamemodify(name, ':h') .. '/' .. ref))
        if path and sources[path] then
          occurrences[path] = (occurrences[path] or 0) + 1
          local id = buf .. ':' .. path .. ':' .. occurrences[path]
          local img = entry and entry.images[id] or api.from_file(path, {
            id=id, buffer=buf, x=0, y=index-1, with_virtual_padding=true, namespace='blog',
          })
          if img then
            -- The browser links a picture that has its own alternative text.
            img.browser_alt = label
            img.browser_link = label and article and article.projectUrl
            img.caption = label or sources[path].alt
            img.text_width = room.width
            img.figure = nil
            if label and line:match('^%s*!%[[^%]]*%]%([^%)]+%)%s*$') then
              -- The header hides the blank rows above the block that opens a document.
              local above = lines[index-1] == '' and index ~= opening
              local offset = above and -1 or (lines[index+1] == '' and 1 or 0)
              img.figure = {offset=offset, source_width=#line}
            end
            -- Enlarging a preview past its own pixels would only blur it.
            local source = sources[path]
            img:render({x=0, y=index-1,
              width=math.min(label and math.max(1, math.floor(room.width * 0.75)) or room.width,
                math.ceil(source.width / cell.width)),
              height=math.min(room.height, math.ceil(source.height / cell.height))})
            keep[id] = img
          end
        end
      end
      for id, img in pairs(entry and entry.images or {}) do
        if not keep[id] then img:clear() end
      end
      buffers[buf] = {tick=tick, width=room.width, height=room.height, cell=cell, images=keep}
    end
  end
end

local function schedule()
  if not scheduled then scheduled = true; vim.schedule(refresh) end
end

-- Whether this workspace path is a picture that the browser can draw.
function M.shows(path)
  return sources[root .. path] ~= nil
end

function M.resize(metrics)
  cell = metrics
  schedule()
end

local function browser_backend()
  local state
  local backend = {features={crop=true}}
  function backend.setup(s) state=s end
  function backend.render_extmark(img)
    local slot = slots[img.id]
    if not slot then
      next_slot = next_slot % 65535 + 1
      slot = {number=next_slot, group='BlogImage' .. next_slot}
      slots[img.id] = slot
      vim.api.nvim_set_hl(0, slot.group, {fg=0x5d0000 + slot.number})
    end
    local width, height = require('image/utils/math').adjust_to_aspect_ratio(
      {cell_width=cell.width, cell_height=cell.height}, img.image_width, img.image_height,
      img.geometry.width, img.geometry.height)
    local row = img.geometry.y
    local changed = slot.width ~= width or slot.height ~= height
    -- A picture and its caption sit in the middle of the text column.
    local function centered(chunks)
      local used = 0
      for _, chunk in ipairs(chunks) do used = used + vim.fn.strdisplaywidth(chunk[1]) end
      local pad = math.floor((img.text_width - used) / 2)
      if pad > 0 then table.insert(chunks, 1, {string.rep(' ', pad), 'Normal'}) end
      return chunks
    end
    local lines = {}
    for y=0,height-1 do
      local codes = {}
      for x=0,width-1 do codes[#codes+1] = 0xe000 + stride*y + x end
      lines[#lines+1] = centered({{vim.fn.list2str(codes, 1), slot.group}})
    end
    local function caption()
      local rows = require('blog.markdown').wrap_parts({{img.caption, 'BlogImageCaption'}}, img.text_width, 1)
      for _, chunks in ipairs(rows) do lines[#lines+1] = centered(chunks) end
    end
    local mark = {id=slot.mark, virt_lines=lines, strict=false}
    local figure = img.figure
    if figure and figure.offset ~= 0 then
      -- A long concealed destination still occupies wrapped rows. Anchor the
      -- figure on its paragraph break and hide its complete Markdown line.
      slot.source = vim.api.nvim_buf_set_extmark(img.buffer, state.extmarks_namespace, row, 0,
        {id=slot.source, conceal_lines=''})
      row = row + figure.offset
      mark.virt_lines_above = figure.offset > 0
      caption()
    else
      if slot.source then
        vim.api.nvim_buf_del_extmark(img.buffer, state.extmarks_namespace, slot.source)
        slot.source = nil
      end
      if figure then
        mark.virt_lines_above = true
        mark.end_col, mark.conceal = figure.source_width, ''
        mark.virt_text, mark.virt_text_pos = centered({{img.caption, 'BlogImageCaption'}}), 'inline'
        mark.priority = 200
      -- An image opened on its own hangs below the empty line of its buffer.
      elseif img.caption then caption() end
    end
    slot.mark = vim.api.nvim_buf_set_extmark(img.buffer, state.extmarks_namespace, row, 0, mark)
    require('blog.viewport').invalidate()
    if changed or img.browser_alt ~= slot.alt or img.browser_link ~= slot.link then
      vim.rpcnotify(channel,'workspace_image_layout',slot.number,sources[img.original_path].path,width,height,img.browser_alt,img.browser_link)
      slot.width,slot.height,slot.alt,slot.link = width,height,img.browser_alt,img.browser_link
    end
    img.is_rendered=true
    state.images[img.id]=img
  end
  function backend.clear(id)
    if not id then
      for _, key in ipairs(vim.tbl_keys(state.images)) do backend.clear(key) end
      return
    end
    local img, slot = state.images[id], slots[id]
    if img and slot then
      if vim.api.nvim_buf_is_valid(img.buffer) then
        vim.api.nvim_buf_del_extmark(img.buffer, state.extmarks_namespace, slot.mark)
        if slot.source then vim.api.nvim_buf_del_extmark(img.buffer, state.extmarks_namespace, slot.source) end
        require('blog.viewport').invalidate()
      end
      img.is_rendered=false
      vim.rpcnotify(channel, 'workspace_image_layout', slot.number)
    end
    state.images[id], slots[id] = nil, nil
  end
  return backend
end

local function image_format(path)
  return vim.fn.fnamemodify(path, ':e'):lower()
end

function M.setup(id, records, metrics)
  channel, cell = id, metrics
  local patterns = {}
  for _, record in ipairs(records) do
    sources[root .. record.path] = record
    local path = vim.fn.escape(record.path, ' ,*?[]{}')
    patterns[#patterns+1] = path
    patterns[#patterns+1] = '*/' .. path
  end

  -- WASI has no terminal ioctl or ImageMagick. The catalog supplies intrinsic
  -- dimensions; native reads of the mounted files still return the originals.
  package.loaded['image/utils/term'] = {get_size=function()
    return {screen_cols=vim.o.columns, screen_rows=vim.o.lines,
      cell_width=cell.width,cell_height=cell.height}
  end}
  package.preload['image/processors/browser'] = function()
    return {
      is_image=function(path) return sources[path] ~= nil end,
      get_format=function(path) return image_format(path) end,
      get_dimensions=function(path) return sources[path] end,
    }
  end
  package.preload['image/backends/browser'] = browser_backend
  api = require('image')
  local integrations = {}
  for _, name in ipairs({'markdown','asciidoc','typst','neorg','syslang','html','css','org'}) do
    integrations[name]={enabled=false}
  end
  api.setup({backend='browser',processor='browser',integrations=integrations,hijack_file_patterns={}})
  vim.api.nvim_set_hl(0, 'BlogImageCaption', {italic=true,fg='#aaa9a1'})
  vim.api.nvim_create_autocmd({'BufWinEnter','BufEnter','FileType','WinResized',
    'TextChanged','TextChangedI','InsertEnter','InsertLeave','VimResized'}, {callback=schedule})
  -- An image reserves its rows in the frame that first shows its document.
  require('blog.markdown').before_paint(refresh)
  vim.api.nvim_create_autocmd('BufUnload', {callback=function(ev) clear(ev.buf) end})
  vim.api.nvim_create_autocmd('BufReadCmd',{pattern=patterns, callback=function(ev)
    local source=sources[buffer_name(ev.buf)]
    if not source then return end
    -- The picture and its name are drawn below this line.
    vim.api.nvim_buf_set_lines(ev.buf,0,-1,false,{''})
    vim.b[ev.buf].workspace_image=true
    vim.bo[ev.buf].buftype='nofile'
    vim.bo[ev.buf].filetype='image'
    local format = image_format(source.path)
    vim.bo[ev.buf].filetype = format ~= '' and format or 'image'
    vim.bo[ev.buf].readonly=true
    vim.bo[ev.buf].modifiable=false
    schedule()
  end})
end
return M
