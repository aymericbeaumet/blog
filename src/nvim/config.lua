local M = {}
local api = vim.api
local home = vim.env.HOME
local home_label = '~aymeric/'
local pages_root = '/nvim/pages/'
local channel, content_window, content_buffer
local tree, desktop, picker_buffer, expanded_tree
local active_path, directory_path, changing_directory, queued_path, width_pending
local track_document, fit_document
local margins = {}
local attachments = {}
local published = {}
local articles = {}
local tree_rows, tree_paths = {}, {}
local active_mark = api.nvim_create_namespace('blog-active-file')

local function notify(event, ...)
  vim.rpcnotify(channel, 'workspace_' .. event, ...)
end

function M.shell_changed(relative)
  local name = home .. '/' .. relative
  -- Preserve unsaved editor changes when the shell writes the same file.
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_get_name(buf) == name and api.nvim_buf_is_loaded(buf) and not vim.bo[buf].modified then
      api.nvim_buf_call(buf, function() vim.cmd('silent keepalt keepjumps edit!') end)
      break
    end
  end
  if tree.is_visible() then tree.reload() end
end

-- WASI provides a virtual root and descriptors but omits these libuv operations.
-- Read directories from the same WASI inode maps that serve native file I/O.
local function configure_wasi()
  local uv = vim.uv
  uv.os_uname = function()
    return {sysname = 'WASI', release = '', version = '', machine = 'wasm32'}
  end
  uv.cwd = function() return home end
  uv.os_homedir = uv.cwd
  -- Show generated topics beside TAGS.md without adding files to the
  -- writable home. Prefer a real workspace entry if the names collide.
  local tag_dir = home .. '/tags'
  local topics
  uv.fs_lstat = function(path)
    local stat = uv.fs_stat(path)
    if not stat and vim.startswith(path, tag_dir .. '/') then
      return uv.fs_stat(pages_root .. path:sub(#home + 2))
    end
    return stat
  end
  uv.fs_realpath = function(path)
    if not path or path == '' then return nil end
    path = vim.fn.simplify(path:sub(1, 1) == '/' and path or home .. '/' .. path)
    if uv.fs_lstat(path) then return path:gsub('/$', '') end
  end
  uv.fs_scandir = function(path)
    local entries = vim.rpcrequest(channel, 'workspace_readdir', path)
    if path == tag_dir then
      topics = topics or vim.rpcrequest(channel, 'workspace_readdir', pages_root .. 'tags')
      local present = {}
      for _, entry in ipairs(entries) do present[entry[1]] = true end
      for _, entry in ipairs(topics) do
        if not present[entry[1]] then table.insert(entries, entry) end
      end
    end
    return {entries=entries, index=0}
  end
  uv.fs_scandir_next = function(handle)
    handle.index = handle.index + 1
    local entry = handle.entries[handle.index]
    if entry then return entry[1], entry[2] end
  end
  for _, name in ipairs({'plenary', 'telescope', 'nvim-tree', 'vim-markdown', 'image', 'mini.clue'}) do
    local dir = '/nvim/plugins/' .. name
    vim.opt.runtimepath:prepend(dir)
    package.path = dir .. '/lua/?.lua;' .. dir .. '/lua/?/init.lua;' .. package.path
  end
end

function M.homepath(path)
  if path == '' then return end
  path = vim.fn.simplify(path):gsub('^%./', '')
  if vim.startswith(path, home .. '/') then return path:sub(#home + 2) end
  if vim.startswith(path, home_label) then return path:sub(#home_label + 1) end
  if path == '.' or path == '..' or vim.startswith(path, '../') then return end
  -- libc may report a file opened through the WASI cwd descriptor as /filename.
  if path ~= '/' and path ~= home and not path:match('^/home/')
    and not path:match('^/nvim/') and not path:match('^/tmp/') then
    return path:gsub('^/', '')
  end
end

local function content_win()
  if not content_buffer or not api.nvim_buf_is_valid(content_buffer) then return end
  if content_window and api.nvim_win_is_valid(content_window)
    and api.nvim_win_get_buf(content_window) == content_buffer then return content_window end
  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    if api.nvim_win_get_buf(win) == content_buffer then return win end
  end
end

local function in_buffer_text()
  local pos = vim.fn.getmousepos()
  return pos.winid == api.nvim_get_current_win() and pos.line > 0
    and pos.screenrow < vim.o.lines - vim.o.cmdheight
end

local function focus_document()
  local win = content_win()
  if win and win ~= api.nvim_get_current_win() then api.nvim_set_current_win(win) end
end

-- Loading with bufload leaves the current window, alternate file and jumplist alone.
-- Only the browser's published Markdown catalog is eligible for login warm-up.
function M.prepare_document(path)
  if not published[path] or not path:match('%.md$') then return end
  local name = home .. '/' .. path
  local buf = vim.fn.bufnr(name)
  if buf < 0 then buf = vim.fn.bufadd(name) end
  if api.nvim_buf_is_loaded(buf) then return end
  -- bufload temporarily enters the buffer to execute its real read/filetype
  -- hooks. Window navigation belongs to the visitor's visible document.
  local ignore = vim.o.eventignore
  vim.opt.eventignore:append({'BufEnter','BufLeave','BufWinEnter','BufWinLeave','WinEnter','WinLeave'})
  local ok, err = pcall(vim.fn.bufload, buf)
  vim.o.eventignore = ignore
  if not ok then error(err) end
end

local function finish_navigation()
  changing_directory = false
  if queued_path then
    local request = queued_path
    queued_path = nil
    vim.schedule(function() M.open(unpack(request)) end)
  end
end

function M.open(path, preserve_view)
  -- A native read can yield to another RPC while nvim-tree is rebuilding its root.
  if changing_directory then queued_path = {path, preserve_view}; return end
  local dir = path:gsub('/$', '')
  if vim.fn.isdirectory(home .. '/' .. dir) == 1 then return M.reveal_directory(dir) end
  if attachments[path] then notify('link', attachments[path]); return end
  local reselected = active_path == path
  local from_directory = directory_path ~= nil
  -- The explorer, the margins and the header settle around the new text.
  -- Show them in the frame that shows it.
  require('blog.markdown').compose(function()
    if from_directory then
      changing_directory = true
      tree.close()
      directory_path, expanded_tree = nil, false
    else
      focus_document()
    end
    local name = home .. '/' .. path
    if not published[path] and not vim.uv.fs_lstat(name) and vim.uv.fs_stat(pages_root .. path) then
      name = pages_root .. path
    end
    local current = api.nvim_get_current_buf()
    if api.nvim_buf_get_name(current) ~= name then
      local buf = vim.fn.bufnr(name)
      if buf >= 0 and api.nvim_buf_is_loaded(buf) then
        vim.bo[buf].buflisted = true
        api.nvim_set_current_buf(buf)
      else api.nvim_cmd({cmd='edit', args={name}, magic={file=false,bar=false}}, {}) end
    end
    if from_directory then track_document(true); M.layout(true) end
    if desktop == false and tree.is_visible() then tree.close() end
    fit_document()
    if preserve_view ~= true and (published[path] or vim.b.workspace_page) and vim.bo.filetype == 'markdown' then
      vim.cmd('normal! gg0zt')
      if reselected then notify('open', path, true) end
    end
  end)
  if from_directory then finish_navigation() end
end

function M.jump_to_heading(fragment)
  focus_document()
  local target = require('blog.markdown').jump_to_heading(fragment)
  if target then
    local win = content_win()
    if win then M.update_outline_active(win) end
  end
  return target
end

-- A link opens in place, or in another browser tab when the visitor asks for
-- one with a modifier or the middle button.
function M.follow_link(target, tab)
  if not target or target == '' or api.nvim_get_mode().mode ~= 'n' or picker_buffer then return false end
  local win = content_win()
  if not win or vim.bo[api.nvim_win_get_buf(win)].filetype ~= 'markdown' then return false end
  tab = tab == true
  if target:match('^[%a][%w+.-]*:') or target:match('^[#/]') then
    notify('link', target, tab)
  else
    local buf = api.nvim_win_get_buf(win)
    local doc = vim.b[buf].workspace_page or M.homepath(api.nvim_buf_get_name(buf))
    if not doc then return false end
    local dir = vim.fn.fnamemodify(home .. '/' .. doc, ':h')
    local file, hash = target:match('^([^#]+)(.*)$')
    local path = vim.fn.simplify(dir .. '/' .. file)
    local relative = M.homepath(path)
    if relative and hash == '' and (attachments[relative] or vim.fn.filereadable(path) == 1) then
      if tab then notify('file_tab', relative, false) else M.open(relative) end
    elseif relative then notify('page', relative, target, tab)
    else notify('link', target, tab) end
  end
  return true
end

-- These options belong to the window. A document warmed during the login was
-- read in a temporary one, so apply them wherever a document is shown.
local function configure_markdown_window()
  vim.wo.conceallevel = 2
  vim.wo.concealcursor = 'nvc'
  vim.opt_local.breakindentopt:append('list:-1')
  -- Neovim paints its three smooth-scroll markers in the leftmost cells.
  -- A fixed sign gutter reserves them even before the buffer's first redraw.
  vim.wo.showbreak = 'NONE'
  vim.wo.signcolumn = 'yes:2'
  vim.opt_local.winhighlight:append({NonText='BlogMargin', SignColumn='Normal'})
end

local function configure_markdown(buf, preview)
  vim.b[buf].blog_article = articles[preview or M.homepath(api.nvim_buf_get_name(buf))]
  vim.bo.filetype = 'markdown'
  -- The WASI build cannot enumerate runtimepath globs from C. Source the exact plugin.
  vim.cmd('source /nvim/plugins/vim-markdown/syntax/markdown.vim')
  vim.cmd('source /nvim/plugins/vim-markdown/ftplugin/markdown.vim')
  -- Keep the initial Markdown paint independent of parsing embedded languages.
  -- Once loaded, the plugin retains its buffer-local syntax across window visits.
  api.nvim_clear_autocmds({group='Mkd', event='BufWinEnter', buffer=buf})
  -- A wrapped list item continues below its text, for bullets as for numbers.
  vim.bo[buf].formatlistpat = [[^\s*\%(\d\+[.)]\|[-*+]\)\s\+]]
  configure_markdown_window()
  require('blog.markdown').setup(preview)
  if preview then return end
  api.nvim_create_autocmd('BufWinEnter', {buffer=buf, callback=function()
    if vim.b[buf].mkd_scan_tick ~= api.nvim_buf_get_changedtick(buf) then notify('fences', buf) end
  end})
  api.nvim_buf_attach(buf, false, {on_lines=function(_, _, _, first, _, last)
    if last <= first then return end
    if last == first + 1 then
      local line = api.nvim_buf_get_lines(buf, first, last, false)[1] or ''
      if not line:match('^%s*```') and not line:match('^%s*~~~') then return end
    end
    notify('fences', buf)
  end})
  vim.keymap.set('n', '<CR>', function()
    local cursor = api.nvim_win_get_cursor(0)
    local tag = require('blog.markdown').tag_at(cursor[1], cursor[2])
    if tag then M.open_tag_name(tag)
    elseif not M.follow_link(require('blog.markdown').link_at(cursor[1], cursor[2] + 1)) then vim.cmd('normal! +') end
  end, {buffer = buf, silent = true, desc = 'Follow Markdown link'})
end

function M.highlight_fences(buf)
  if not api.nvim_buf_is_loaded(buf) or vim.b[buf].mkd_scan_tick == api.nvim_buf_get_changedtick(buf) then return end
  local win = vim.fn.bufwinid(buf)
  if win ~= -1 then
    api.nvim_win_call(win, function()
      api.nvim_exec_autocmds('CursorHold', {group='Mkd', buffer=buf, modeline=false})
    end)
  end
end

local function highlight_active(reveal)
  local win = tree and tree.winid()
  if not win or not api.nvim_win_is_valid(win) then return end
  local buf = api.nvim_win_get_buf(win)
  api.nvim_buf_clear_namespace(buf, active_mark, 0, -1)
  local line = active_path and tree_paths[home .. '/' .. active_path]
  if line and line <= api.nvim_buf_line_count(buf) then
    -- The band fills its row as the cursor line does. nvim-tree colors each
    -- name at the user priority, which the open file's color has to exceed.
    api.nvim_buf_set_extmark(buf, active_mark, line - 1, 0,
      {end_row=line, end_col=0, hl_group='BlogCurrentRow', hl_eol=true})
    local name = vim.fs.basename(active_path)
    local from = api.nvim_buf_get_lines(buf, line - 1, line, false)[1]:find(name, 1, true)
    if from then
      api.nvim_buf_set_extmark(buf, active_mark, line - 1, from - 1,
        {end_col=from - 1 + #name, hl_group='BlogCurrentFile', priority=vim.hl.priorities.user + 1})
    end
    if reveal then api.nvim_win_set_cursor(win, {line, 0}) end
  elseif reveal and active_path then
    tree.find_file({buf=home .. '/' .. active_path})
  end
end

track_document = function(force)
  if changing_directory and force ~= true then return end
  if vim.bo.buftype ~= '' and not vim.b.workspace_image and not vim.b.workspace_page then return end
  local path = vim.b.workspace_page or M.homepath(api.nvim_buf_get_name(0))
  if path and vim.fn.isdirectory(home .. '/' .. path) == 1 then
    vim.schedule(function() M.reveal_directory(path:gsub('/$', '')) end)
    return
  end
  if directory_path and path and path ~= '' then
    local previous = directory_path
    vim.schedule(function() if directory_path == previous then M.open(path) end end)
    return
  end
  if path and attachments[path] then
    local win, previous = api.nvim_get_current_win(), content_buffer
    vim.schedule(function()
      if previous and api.nvim_win_is_valid(win) and api.nvim_buf_is_valid(previous) then
        api.nvim_win_set_buf(win, previous)
      end
      notify('link', attachments[path])
    end)
    return
  end
  if path and path ~= '' and not path:match('^NvimTree_%d+$') then
    content_buffer = api.nvim_get_current_buf()
    content_window = api.nvim_get_current_win()
    -- WASI reports empty Unix mode bits on writable files.
    if vim.bo.buftype == '' and vim.bo.readonly ~= (vim.b.workspace_page ~= nil) then
      vim.bo.readonly = vim.b.workspace_page ~= nil
    end
    if path ~= active_path then
      active_path = path
      highlight_active(true)
      notify('open', path)
    end
    M.sync_width()
  end
end

local function configure_buffers()
  api.nvim_create_autocmd('TextYankPost', {callback=function()
    local yank = vim.v.event
    if yank.operator ~= 'y' then return end
    if yank.regname ~= '' and yank.regname ~= '"' and yank.regname ~= '+' and yank.regname ~= '*' then return end
    local text = table.concat(yank.regcontents, '\n')
    notify('yank', yank.regtype == 'V' and text .. '\n' or text)
  end})
  api.nvim_create_autocmd({'BufEnter', 'WinEnter', 'BufFilePost'}, {callback=track_document})
  api.nvim_create_autocmd({'BufRead', 'BufNewFile'}, {pattern = '*.md', callback = function(event)
    local name = api.nvim_buf_get_name(event.buf)
    if event.event == 'BufNewFile' and vim.startswith(name, home .. '/tags/') then
      local topic = pages_root .. name:sub(#home + 2)
      if vim.fn.filereadable(topic) == 1 then
        api.nvim_buf_set_lines(event.buf, 0, -1, false, vim.fn.readfile(topic))
        vim.bo[event.buf].buftype = 'nowrite'
        vim.bo[event.buf].modified = false
        name = topic
      end
    end
    if vim.startswith(name, pages_root) then
      vim.b[event.buf].workspace_page = name:sub(#pages_root + 1)
      vim.bo[event.buf].modifiable = false
      vim.bo[event.buf].readonly = true
    end
    configure_markdown(event.buf)
  end})
  local external = vim.tbl_keys(attachments)
  if #external > 0 then
    for i, path in ipairs(external) do external[i] = '*/' .. path end
    api.nvim_create_autocmd('BufReadCmd', {pattern=external, callback=function(ev)
      vim.bo[ev.buf].bufhidden = 'wipe'
    end})
  end
  api.nvim_create_autocmd('BufWipeout', {callback=function(ev) require('blog.markdown').forget(ev.buf) end})
  api.nvim_create_autocmd('BufNewFile', {callback=function(ev) vim.b[ev.buf].workspace_new = true end})
  api.nvim_create_autocmd('BufWinEnter', {pattern='*.md', callback=function()
    configure_markdown_window()
    require('blog.markdown').render()
  end})
  api.nvim_create_autocmd('BufWritePost', {callback = function(event)
    local path = vim.fn.fnamemodify(event.file, ':p')
    local relative = M.homepath(path)
    if relative then
      notify('write', relative)
      if vim.b[event.buf].workspace_new then
        vim.b[event.buf].workspace_new = nil
        if tree.is_visible() then tree.reload() end
      end
    end
  end})
end

local function configure_appearance()
  vim.o.hidden = true
  vim.o.mouse = 'a'
  vim.o.mousescroll = 'ver:1,hor:1'
  vim.o.smoothscroll = true
  vim.o.swapfile = false
  vim.o.backup = false
  vim.o.writebackup = false
  vim.o.modeline = false
  vim.o.wrap = true
  vim.o.linebreak = true
  -- Wrap at word boundaries. Breaking after punctuation leaves the following
  -- space at the start of a screen line when emphasis is concealed.
  vim.o.breakat = ' ' .. string.char(9)
  vim.o.breakindent = true
  vim.o.textwidth = 80
  for _, key in ipairs({'j', 'k'}) do
    vim.keymap.set({'n', 'x'}, key, function()
      return vim.v.count == 0 and (vim.bo.buftype == '' or vim.b.workspace_page) and 'g' .. key or key
    end, {expr=true, silent=true})
  end
  vim.o.foldenable = false
  vim.o.foldcolumn = '0'
  vim.o.number = false
  vim.o.relativenumber = false
  vim.o.laststatus = 3
  vim.o.cmdheight = 0
  vim.o.showmode = false
  vim.o.ruler = false
  vim.o.shortmess = vim.o.shortmess .. 'I'
  vim.o.tabstop = 4
  vim.o.shiftwidth = 4
  vim.o.expandtab = true
  -- The explorer's divider continues across the row that ends the header.
  vim.o.fillchars = 'eob: ,vert: ,horizup: ,horizdown: ,vertleft: ,vertright:▏,verthoriz: '
  local colors = {
    Normal = {fg='#d3d5da', bg='#0b0c0e'}, LineNr = {fg='#82868d'}, CursorLineNr = {fg='#f5b96c'},
    NormalFloat = {fg='#d3d5da', bg='#13151a'}, FloatBorder = {fg='#434752', bg='#13151a'},
    FloatTitle = {fg='#f2f2f4', bg='#13151a', bold=true},
    Pmenu = {fg='#d3d5da', bg='#13151a'}, PmenuSel = {fg='#f2f2f4', bg='#30333a', bold=true},
    MiniClueBorder = {link='FloatBorder'}, MiniClueTitle = {link='FloatTitle'},
    MiniClueDescGroup = {fg='#9ad0cb', bg='#13151a'}, MiniClueDescSingle = {fg='#d3d5da', bg='#13151a'},
    MiniClueNextKey = {fg='#f5b96c', bg='#13151a', bold=true},
    MiniClueNextKeyWithPostkeys = {fg='#e5a784', bg='#13151a', bold=true},
    MiniClueSeparator = {fg='#5c606b', bg='#13151a'},
    BlogHomePath = {fg='#a6aab4', bg='#23252a'},
    BlogStatusMode = {fg='#f2f2f4', bg='#23252a', bold=true},
    BlogStatusModeInsert = {fg='#accda1', bg='#23252a', bold=true},
    BlogStatusModeVisual = {fg='#f5b96c', bg='#23252a', bold=true},
    BlogStatusSep = {fg='#505460', bg='#23252a'},
    BlogStatusInfo = {fg='#aeb2bc', bg='#23252a'},
    BlogScrollbar = {bg='#5b5f6a'},
    BlogCurrentRow = {bg='#292c32'}, BlogCurrentFile = {fg='#f5f5f7', bold=true},
    BlogMargin = {fg='#0b0c0e', bg='#0b0c0e'}, BlogArticleRule = {fg='#2b2d31'},
    BlogOutline = {fg='#8a8e97'}, BlogOutlineTop = {fg='#7f848e'},
    BlogOutlineActive = {fg='#eef0f4', bold=true},
    WinSeparator = {fg='#33353a'}, StatusLine = {fg='#eef0f4', bg='#23252a', bold=true},
    Visual = {bg='#373f50'}, Search = {bg='#f5b96c', fg='#0b0c0e'},
    Comment = {fg='#a3a6ad'}, Title = {fg='#f2f2f4', bold=true}, Statement = {fg='#e5a784'},
    String = {fg='#accda1'}, Identifier = {fg='#9ad0cb'}, Special = {fg='#ceb2cf'},
    htmlH1 = {fg='#f2f2f4', bold=true}, htmlH2 = {fg='#f0f0f2', bold=true},
    htmlH3 = {fg='#ccd0d7', bold=true}, htmlLink = {fg='#edf0f5', underline=true},
    BlogArticleTitle = {fg='#f4f4f5'}, BlogReference = {link='htmlLink'},
    mkdListItem = {fg='#9297a2'}, mkdCode = {fg='#cbb4db'},
    NvimTreeNormal = {fg='#acafb8', bg='#101114'}, NvimTreeNormalNC = {link='NvimTreeNormal'},
    NvimTreeFolderName = {fg='#bfc2c9'}, NvimTreeOpenedFolderName = {fg='#d4d6db', bold=true},
    NvimTreeRootFolder = {fg='#e7e8eb', bold=true}, NvimTreeFolderArrowClosed = {fg='#8a8e97'},
    NvimTreeFolderArrowOpen = {fg='#8a8e97'}, NvimTreeIndentMarker = {fg='#393c43'},
    NvimTreeExecFile = {fg='#b5b8be'}, NvimTreeImageFile = {fg='#aeb2bc'},
    NvimTreeSpecialFile = {fg='#dbdce0', bold=true}, NvimTreeCursorLine = {bg='#303339'},
    TelescopeNormal = {fg='#d3d5da', bg='#101114'},
    TelescopeBorder = {fg='#4c505c', bg='#101114'}, TelescopeTitle = {fg='#f2f2f4', bg='#101114', bold=true},
    TelescopePreviewNormal = {fg='#d3d5da', bg='#0b0c0e'},
    TelescopePreviewBorder = {fg='#4c505c', bg='#0b0c0e'},
    TelescopePreviewTitle = {fg='#f2f2f4', bg='#0b0c0e', bold=true},
    TelescopePromptNormal = {fg='#f2f2f4', bg='#15171c'},
    TelescopePromptBorder = {fg='#5a5f6d', bg='#15171c'},
    TelescopePromptTitle = {fg='#f5b96c', bg='#15171c', bold=true},
    TelescopePromptPrefix = {fg='#9ad0cb', bg='#15171c', bold=true},
    TelescopeSelection = {bg='#30333a'}, TelescopeSelectionCaret = {fg='#f5b96c', bg='#30333a', bold=true},
    TelescopeMatching = {fg='#ffd1ff', bg='#553353', bold=true},
    BlogPickerEntry = {fg='#d3d5da'},
    BlogPickerPreview = {bg='#0b0c0e'},
  }
  for group, attrs in pairs(colors) do api.nvim_set_hl(0, group, attrs) end
  -- A Java fence must not re-source Markdown inside Javadoc and replace the
  -- outer buffer's fence regions. Vimscript examples need no embedded runtimes.
  vim.g.java_ignore_markdown, vim.g.java_ignore_html, vim.g.vimsyn_embed = 1, 1, 0
  vim.g.r_syntax_fun_pattern = 1
  vim.g.vim_markdown_fenced_languages = vim.fn.readfile(vim.env.VIMRUNTIME .. '/fence-languages')
  vim.g.vim_markdown_folding_disabled = 1
  vim.g.vim_markdown_conceal = 1
  vim.g.vim_markdown_conceal_code_blocks = 0
  vim.cmd('syntax enable')
  -- The runtime asks :runtime! for brace patterns, which need a directory
  -- listing that the WASI build cannot provide. Name each syntax file instead.
  -- Markdown buffers load vim-markdown explicitly.
  api.nvim_create_autocmd('Syntax', {callback=function(event)
    if vim.b[event.buf].current_syntax then return end
    for name in event.match:gmatch('[^.]+') do
      if name ~= 'markdown' and name:match('^[%w_]+$') then
        vim.cmd('runtime! syntax/' .. name .. '.vim syntax/' .. name .. '.lua')
      end
    end
  end})
  -- The help filetype plugin hides tag markup with these window options.
  api.nvim_create_autocmd('FileType', {pattern='help', callback=function()
    vim.opt_local.conceallevel = 2
    vim.opt_local.concealcursor = 'nc'
  end})
end

-- An index such as README.md or NOTES.md leads its folder. Dated entries
-- follow from the newest, then the other names.
local function sort_names(a, b)
  local index_a, index_b = a:match('^%u+%.md$') ~= nil, b:match('^%u+%.md$') ~= nil
  if index_a ~= index_b then return index_a end
  local dated_a = a:match('^%d%d%d%d%-%d%d%-%d%d%-') ~= nil
  local dated_b = b:match('^%d%d%d%d%-%d%d%-%d%d%-') ~= nil
  if dated_a ~= dated_b then return dated_a end
  if dated_a then return a > b end
  return a < b
end

local home_order = {}
for name, rank in pairs({['README.md']=1, notes=2, projects=3, talks=4, assets=6, tags=7}) do
  home_order[home .. '/' .. name] = rank
end

local function sort_nodes(nodes)
  table.sort(nodes, function(a, b)
    local rank_a = home_order[a.absolute_path] or 5
    local rank_b = home_order[b.absolute_path] or 5
    if rank_a ~= rank_b then return rank_a < rank_b end
    if a.type ~= b.type then return a.type == 'directory' end
    return sort_names(a.name, b.name)
  end)
end

local function tree_label(path)
  if path == home then return home_label end
  if vim.startswith(path, home .. '/') then return home_label .. path:sub(#home + 2) .. '/' end
  return path:gsub('/$', '') .. '/'
end

local function folders_open()
  for _, node in pairs(tree_rows) do
    if node.type == 'directory' and node.open then return true end
  end
  return false
end

-- The root row folds every folder, and unfolds them once they are all folded.
local function toggle_folders()
  if folders_open() then tree.collapse_all(); return end
  local win = tree.winid()
  if not win then return end
  api.nvim_win_call(win, function()
    api.nvim_win_set_cursor(win, {1, 0})
    tree.expand_all()
  end)
end

local tree_fraction, preferred_tree_height, tree_resized = 0.2, nil, false
local function minimum_tree_width()
  return math.ceil((vim.o.columns - 1) / 5)
end
local function tree_width()
  local available = vim.o.columns - 1 -- the divider occupies one column
  local width = math.floor(available * tree_fraction + 0.5)
  return math.max(minimum_tree_width(), math.min(width, math.floor(available * 2 / 5)))
end

local outline_ns = api.nvim_create_namespace('blog-outline')
local outline_active_ns = api.nvim_create_namespace('blog-outline-active')
local outline_buf, outline_sections, outline_top, outline_indent, outline_width, outline_rows, outline_active

local function close_margin(side)
  local win = margins[side]
  margins[side] = nil
  if side == 'right' then
    outline_buf, outline_sections, outline_width, outline_rows, outline_active = nil, nil, nil, nil, -1
  end
  if win and api.nvim_win_is_valid(win) then api.nvim_win_close(win, true) end
end

local function close_margins()
  close_margin('left')
  close_margin('right')
end

local function section_labels(sections)
  local top = math.huge
  for _, section in ipairs(sections) do top = math.min(top, section.level) end
  local labels = {}
  for i, section in ipairs(sections) do
    labels[i] = string.rep('  ', section.level - top) .. section.title:gsub('%[(.-)%]%b()', '%1')
  end
  return labels
end

local function wrap_outline_label(label, max_width)
  local lead, text = label:match('^(%s*)(.*)$')
  local inner = math.max(4, max_width - #lead)
  local wrapped, current = {}, ''
  for word in text:gmatch('%S+') do
    if current == '' then
      current = word
    elseif vim.fn.strdisplaywidth(current) + 1 + vim.fn.strdisplaywidth(word) <= inner then
      current = current .. ' ' .. word
    else
      wrapped[#wrapped + 1] = lead .. current
      current = word
    end
  end
  if current ~= '' then wrapped[#wrapped + 1] = lead .. current end
  return #wrapped > 0 and wrapped or {label}
end

function M.update_outline_active(win, offset, fraction)
  local pad = margins.right
  if not pad or not api.nvim_win_is_valid(pad) or picker_buffer or not outline_sections or #outline_sections == 0 then return end
  if not outline_buf or not api.nvim_buf_is_valid(outline_buf) or api.nvim_win_get_buf(pad) ~= outline_buf then return end
  win = win or content_win()
  if not win or not api.nvim_win_is_valid(win) or win ~= content_win() then return end
  local buf = api.nvim_win_get_buf(win)
  local view = api.nvim_win_call(win, vim.fn.winsaveview)
  local first = require('blog.markdown').first_row(buf) or 1
  local at_top = (offset ~= nil and offset <= 0) or (offset == nil and view.skipcol == 0 and view.topline <= first)
  local idx = 0
  if not at_top then
    if fraction ~= nil and fraction >= 1 then
      idx = #outline_sections
    else
      local info = vim.fn.getwininfo(win)[1]
      local cutoff = view.topline + math.min(5, math.max(1, math.floor(info.height / 5)))
      for i, section in ipairs(outline_sections) do
        if section.row and section.row <= cutoff then idx = i end
      end
      local cursor_row = api.nvim_win_get_cursor(win)[1]
      for i, section in ipairs(outline_sections) do
        if section.row == cursor_row and i > idx then idx = i end
      end
    end
  end
  if idx == outline_active then return end
  outline_active = idx
  api.nvim_buf_clear_namespace(outline_buf, outline_active_ns, 0, -1)
  local span = outline_rows and outline_rows[idx]
  if span then
    for row = span[1], span[2] do
      local line = api.nvim_buf_get_lines(outline_buf, row, row + 1, false)[1]
      if line and #line > outline_indent then
        local lead = #(line:match('^%s*', outline_indent + 1) or '')
        api.nvim_buf_set_extmark(outline_buf, outline_active_ns, row, outline_indent + lead, {
          end_col=#line, hl_group='BlogOutlineActive', priority=200,
        })
      end
    end
  end
end

-- Keep the outline inside the existing margin, two cells clear of the right
-- edge so wrapped links never sit under the scrollbar's resize target.
local function render_outline(win, sections, top, indent)
  local buf = api.nvim_win_get_buf(win)
  local width = api.nvim_win_get_width(win)
  if outline_buf == buf and outline_sections == sections and outline_top == top
    and outline_indent == indent and outline_width == width then return end
  outline_buf, outline_sections, outline_top, outline_indent, outline_width, outline_rows, outline_active =
    buf, sections, top, indent, width, {}, -1
  vim.bo[buf].modifiable = true
  api.nvim_buf_clear_namespace(buf, outline_ns, 0, -1)
  api.nvim_buf_clear_namespace(buf, outline_active_ns, 0, -1)
  local lines, marks = {}, {}
  if sections then
    for _ = 1, top do lines[#lines+1] = '' end
    local padding = string.rep(' ', indent)
    local max_width = math.max(8, width - indent - 2)
    lines[#lines+1] = padding .. '↑ Top'
    outline_rows[0] = {top, top}
    marks[#marks+1] = {row=top, start_col=indent, end_col=#lines[#lines], hl='BlogOutlineTop', url='#top'}
    for i, label in ipairs(section_labels(sections)) do
      local first_row = #lines
      for _, part in ipairs(wrap_outline_label(label, max_width)) do
        lines[#lines+1] = padding .. part
        local lead = #(part:match('^%s*') or '')
        marks[#marks+1] = {
          row=#lines - 1, start_col=indent + lead, end_col=#lines[#lines],
          hl='BlogOutline', url='#' .. sections[i].id,
        }
      end
      outline_rows[i] = {first_row, #lines - 1}
    end
  end
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  for _, mark in ipairs(marks) do
    api.nvim_buf_set_extmark(buf, outline_ns, mark.row, mark.start_col, {
      end_col=mark.end_col, hl_group=mark.hl, url=mark.url, priority=100,
    })
  end
  vim.bo[buf].modifiable = false
  vim.wo[win].wrap, vim.wo[win].linebreak, vim.wo[win].breakindent = true, true, true
  vim.wo[win].breakindentopt = 'min:1'
  api.nvim_win_set_cursor(win, {1, 0})
  if sections then M.update_outline_active(content_win()) end
end

local function fit_reading_window()
  local win = content_win()
  if desktop == nil or directory_path or not win or vim.bo[api.nvim_win_get_buf(win)].filetype ~= 'markdown' then
    close_margins()
    return
  end
  local sidebar = tree.winid()
  -- Once the visitor makes another split, leave the full layout under Vim's control.
  for _, other in ipairs(api.nvim_tabpage_list_wins(0)) do
    if other ~= win and other ~= sidebar and other ~= margins.left and other ~= margins.right
      and not vim.b[api.nvim_win_get_buf(other)].blog_header_owner
      and api.nvim_win_get_config(other).relative == '' then
      close_margins()
      return
    end
  end
  local gutter = vim.fn.getwininfo(win)[1].textoff
  local tree_space = desktop and sidebar and api.nvim_win_get_width(sidebar) + 1 or 0
  local pane = vim.o.columns - tree_space
  local text_width = math.max(1, math.min(80, pane - 2 * gutter))
  local extra = pane - gutter - text_width
  if extra <= 0 then close_margins(); return end
  local buf = api.nvim_win_get_buf(win)
  local can_outline = desktop and published[M.homepath(api.nvim_buf_get_name(buf))]
  local left, outline_gap, sections
  if desktop and (not tree_resized or not sidebar) then
    -- By default, center the rendered Markdown column on the full page,
    -- independent of the explorer and the right outline. Round up so the
    -- grid's right-edge pixel remainder balances odd column counts.
    local ideal_start = math.ceil((vim.o.columns - text_width) / 2)
    local desired_left = ideal_start - tree_space - gutter
    if desired_left == 1 then
      -- A padding split needs two cells, including its separator. Shorten the
      -- reading column by two to keep its center when only one cell is available.
      left, extra = 2, extra + 2
    else
      left = math.max(0, math.min(extra, desired_left))
    end
    local right_space = extra - left
    if can_outline and right_space >= 6 + 20 then
      sections = require('blog.markdown').sections(buf)
      outline_gap = math.max(6, math.min(8, math.floor((right_space - 36) / 2)))
    end
  else
    -- On phones, or after the visitor resizes the explorer, lay out inside the
    -- remaining pane rather than forcing full-page centering.
    local spare = pane - text_width
    if can_outline and spare >= 6 + 6 + 20 then
      sections = require('blog.markdown').sections(buf)
    end
    local gap = math.ceil(spare / 2)
    if sections and #sections > 0 then
      -- Give section labels 36 columns before widening the gaps around the text.
      gap = math.max(6, math.min(8, math.floor((spare - 36) / 2)))
    end
    left = math.max(0, gap - gutter)
    -- A padding split needs two cells, including its separator. Shorten the
    -- reading column by two to keep its center when only one cell is available.
    if left == 1 then left, extra = 2, extra + 2 end
    outline_gap = gap
  end
  -- Each padding window takes at least one cell plus its invisible separator.
  for _, side in ipairs({'left', 'right'}) do
    local space = side == 'left' and left or extra - left
    if space == 0 then close_margin(side)
    else
      local width = math.max(1, space - 1)
      local pad = margins[side]
      if not pad or not api.nvim_win_is_valid(pad) then
        local pad_buf = api.nvim_create_buf(false, true)
        vim.bo[pad_buf].bufhidden = 'wipe'
        vim.bo[pad_buf].modifiable = false
        -- A full-height margin anchors the outline when Insert hides the header.
        pad = api.nvim_open_win(pad_buf, false, {win=desktop and side == 'right' and -1 or win, split=side, width=width,
          focusable=false, mouse=false, style='minimal'})
        vim.wo[pad].winfixwidth = true
        margins[side] = pad
      elseif api.nvim_win_get_width(pad) ~= width then api.nvim_win_set_width(pad, width) end
      if side == 'right' then
        local shown = not picker_buffer and sections and #sections > 0 and sections or nil
        local top = shown and require('blog.markdown').outline_top(win, api.nvim_win_get_height(pad)) or 0
        render_outline(pad, shown, top, math.max(0, (outline_gap or 6) - 1))
      end
    end
  end
end

fit_document = function()
  fit_reading_window()
  -- Restoring a buffer can restore its gutter after BufWinEnter without
  -- resizing the window. Reflow virtual header rows at the final text width.
  local win = content_win()
  if win then require('blog.markdown').reflow_header(win) end
end

function M.sync_width()
  if width_pending or desktop == nil then return end
  width_pending = true
  vim.schedule(function()
    width_pending = false
    require('blog.markdown').compose(fit_document)
  end)
end

function M.resize_tree(axis, size)
  local win = tree.winid()
  if not win or directory_path then return end
  if desktop and axis == 'column' then
    tree_fraction = math.max(0.2, math.min(size / (vim.o.columns - 1), 0.4))
    local width = tree_width()
    if api.nvim_win_get_width(win) == width then return end
    tree_resized = true
    require('blog.markdown').compose(function()
      api.nvim_win_set_width(win, width)
      fit_document()
    end)
  elseif not desktop and axis == 'row' then
    preferred_tree_height = math.max(2, math.min(size, vim.o.lines - 4))
    if api.nvim_win_get_height(win) == preferred_tree_height then return end
    api.nvim_win_set_height(win, preferred_tree_height)
  else return end
  -- Deliver the new grid before acknowledging the drag so the browser can
  -- coalesce the displacement accumulated while Neovim was painting it.
  vim.cmd('redraw')
end

local function configure_tree()
  vim.g.loaded_netrw = 1
  vim.g.loaded_netrwPlugin = 1
  local plugin = require('nvim-tree.api')
  tree = plugin.tree
  require('nvim-tree').setup({
    disable_netrw = true,
    hijack_directories = {enable = false},
    git = {enable = false}, filesystem_watchers = {enable = false},
    update_focused_file = {enable = false}, filters = {dotfiles = true},
    sort = {sorter = sort_nodes}, view = {signcolumn='no', preserve_window_proportions=true, width = tree_width},
    renderer = {root_folder_label = tree_label,
      indent_markers = {enable = true},
      decorators = {'Hidden','Modified','Bookmark','Diagnostics','Copied','Cut'},
      icons = {show = {file=false, folder=false, git=false, bookmarks=false},
        glyphs = {folder = {arrow_closed='›', arrow_open='⌄'}}}},
    actions = {expand_all={exclude={'assets', 'tags'}}, change_dir={enable=false},
      open_file = {relative_path = false, window_picker = {enable = false}}},
    on_attach = function(buf)
      plugin.map.on_attach.default(buf)
      if package.loaded['mini.clue'] then require('mini.clue').enable_buf_triggers(buf) end
      local function open_node()
        if api.nvim_win_get_cursor(0)[1] == 1 then
          if directory_path then M.directory_up() else toggle_folders() end
          return
        end
        local node = tree.get_node_under_cursor()
        local path = node and M.homepath(node.absolute_path)
        if path and node.type ~= 'directory' then M.open(path)
        else plugin.node.open.edit() end
      end
      vim.keymap.set('n', '-', M.directory_up, {buffer=buf, silent=true})
      vim.keymap.set('n', '<C-]>', function()
        local node = tree.get_node_under_cursor()
        if node and node.absolute_path then
          local folder = node.type == 'directory' and node.absolute_path or vim.fs.dirname(node.absolute_path)
          local path = M.homepath(folder)
          if path then M.reveal_directory(path) end
        end
      end, {buffer=buf, silent=true})
      vim.keymap.set('n', '<CR>', open_node, {buffer=buf, silent=true})
      vim.keymap.set('n', '<LeftRelease>', function()
        if in_buffer_text() then open_node() end
      end, {buffer=buf, silent=true})
    end,
  })
  local inset = api.nvim_create_namespace('blog-explorer-inset')
  plugin.events.subscribe(plugin.events.Event.TreeRendered, function()
    local core = require('nvim-tree.core')
    local explorer = core.get_explorer()
    tree_rows = explorer:get_nodes_by_line(core.get_nodes_starting_line())
    tree_paths = {[core.get_cwd()]=1}
    for row, node in pairs(tree_rows) do tree_paths[node.absolute_path] = row end
    local buf = api.nvim_win_get_buf(tree.winid())
    api.nvim_buf_clear_namespace(buf, inset, 0, -1)
    for row = 0, api.nvim_buf_line_count(buf) - 1 do
      api.nvim_buf_set_extmark(buf, inset, row, 0, {
        virt_text={{'  '}}, virt_text_pos='inline', hl_mode='combine',
      })
    end
    highlight_active(false)
  end)
  plugin.events.subscribe(plugin.events.Event.TreeClose, M.sync_width)
  plugin.events.subscribe(plugin.events.Event.TreeOpen, M.sync_width)
  -- Let the native renderer project clickable ranges through clipping and floats.
  local ns = api.nvim_create_namespace('blog-explorer-actions')
  api.nvim_set_decoration_provider(ns, {
    on_win=function(_, win, buf)
      local ft = vim.bo[buf].filetype
      if ft == 'NvimTree' or ft == 'TelescopeResults' then return true end
      local picker = picker_buffer and require('telescope.actions.state').get_current_picker(picker_buffer)
      return picker and win == picker.preview_win or false
    end,
    on_line=function(_, win, buf, row)
      local text = api.nvim_buf_get_lines(buf, row, row+1, false)[1] or ''
      local ft = vim.bo[buf].filetype
      if ft ~= 'NvimTree' and ft ~= 'TelescopeResults' then
        api.nvim_buf_set_extmark(buf, ns, row, 0, {
          end_row=row+1, end_col=0, hl_group='BlogPickerPreview', hl_eol=true, priority=0, ephemeral=true,
        })
        return
      end
      if not text:find('%S') then return end
      local mark = {end_col=#text, ephemeral=true}
      if ft == 'NvimTree' then
        local node = tree_rows[row+1]
        local path = row == 0 and (directory_path or '') or (node and M.homepath(node.absolute_path))
        if not path then return end
        local folder = node and node.type == 'directory' or row == 0
        mark.url = home_label .. path .. (path ~= '' and folder and '/' or '')
      else
        local picker = picker_buffer and require('telescope.actions.state').get_current_picker(picker_buffer)
        local entry = picker and picker.manager and picker.manager:get_entry(picker:get_index(row))
        if not entry then return end
        mark.url, mark.hl_group, mark.priority = 'telescope:' .. entry.index, 'BlogPickerEntry', 0
      end
      api.nvim_buf_set_extmark(buf, ns, row, 0, mark)
    end,
  })
  vim.cmd('source /nvim/plugins/nvim-tree/plugin/nvim-tree.lua')
end

local function mobile_tree_height()
  if preferred_tree_height then return math.max(2, math.min(preferred_tree_height, vim.o.lines - 4)) end
  return math.max(2, math.min(8, math.floor((vim.o.lines - vim.o.cmdheight - 2) / 3)))
end

local function open_tree()
  close_margins()
  -- Passing path on every open makes nvim-tree rebuild and collapse all nodes.
  local opts = {}
  if not expanded_tree then opts.path = home end
  if desktop == false and not tree.is_visible() then
    opts.winid = api.nvim_open_win(0, false, {split='above', win=-1, height=mobile_tree_height()})
  end
  tree.open(opts)
  api.nvim_win_call(tree.winid(), function() vim.opt_local.fillchars:append({vert='▏',horiz='▔'}) end)
  if desktop == false then vim.wo.winfixheight = true end
  if not expanded_tree then
    api.nvim_win_set_cursor(0, {1, 0})
    tree.expand_all()
    expanded_tree = true
  end
  highlight_active(true)
end

function M.toggle_tree()
  if directory_path then return M.open('README.md') end
  -- The explorer takes its cells from the document and returns them.
  require('blog.markdown').compose(function()
    if tree.is_visible() then tree.close() else open_tree() end
    fit_document()
  end)
end

function M.layout(initial)
  M.update_statusline()
  local wide = vim.o.columns >= 92
  if directory_path then desktop = wide; return end
  local previous_tree = tree.winid()
  if not initial and wide == desktop then
    if wide and margins.right and api.nvim_win_is_valid(margins.right) then
      local edge = vim.fn.getwininfo(margins.right)[1]
      -- Fixed-width margins can leave the native split layout wider than a
      -- newly shrunken grid. Refit it before distributing the available cells.
      if edge.wincol + edge.width - 1 > vim.o.columns then vim.cmd('wincmd =') end
    end
    if previous_tree then
      if wide then api.nvim_win_set_width(previous_tree, tree_width())
      else api.nvim_win_set_height(previous_tree, mobile_tree_height()) end
    end
    fit_document()
    return
  end
  local document = content_win() or api.nvim_get_current_win()
  if wide ~= desktop then close_margins() end
  if previous_tree and wide ~= desktop then tree.close() end
  desktop = wide
  require('nvim-tree.config').g.actions.open_file.quit_on_open = not wide
  if initial or previous_tree then open_tree() end
  if api.nvim_win_is_valid(document) then api.nvim_set_current_win(document) end
  fit_document()
end

-- The prompt that Telescope last scored and selected a result for, and a
-- press that arrived before it had.
local picker_scored, picker_pressed

local function open_picker(unscored)
  if not picker_buffer or not api.nvim_buf_is_valid(picker_buffer) then return end
  local picker = require('telescope.actions.state').get_current_picker(picker_buffer)
  return picker and (unscored or picker.manager) and picker
end

-- The window's rectangle when it holds this screen cell, widened by a border.
local function cell_in(win, row, col, border)
  if not win or not api.nvim_win_is_valid(win) then return end
  local rect, edge = vim.fn.getwininfo(win)[1], border or 0
  if row >= rect.winrow - 1 - edge and row < rect.winrow - 1 + rect.height + edge
    and col >= rect.wincol - 1 - edge and col < rect.wincol - 1 + rect.width + edge then return rect end
end

-- Telescope uses non-focusable result windows. Hit-test its actual window
-- position so the pointer reaches the entry that it is over. A list that is
-- still being scored has the line and no entry yet.
local function result_row(picker, row, col, unscored)
  local rect = cell_in(picker.results_win, row, col)
  local line = rect and row - (rect.winrow - 1) + rect.topline - 1
  if not line or line < 0 then return end
  if unscored or (line < picker.manager:num_results() and picker:can_select_row(line)) then return line end
end

-- Moving the pointer over a result previews it, as the arrow keys do.
function M.picker_hover(row, col)
  local picker = open_picker(true)
  if not picker then return end
  -- Telescope selects its first result once it has scored a prompt. A pointer
  -- that moves before then names the row to select instead.
  if picker_scored ~= picker:_get_prompt() then
    local line = result_row(picker, row, col, true)
    if line then picker.default_selection_index = picker:get_index(line) end
  end
  local line = picker.manager and result_row(picker, row, col)
  if line and line ~= picker:get_selection_row() then picker:set_selection(line) end
end

-- One press acts in a picker. The browser drops the rest of a double click.
function M.picker_press(row, col, index)
  local picker = open_picker(true)
  if not picker then return end
  -- Scoring moves the results. A press waits for the one that it meant.
  if picker_scored ~= picker:_get_prompt() then
    picker_pressed = {row, col, index}
    return
  end
  local actions = require('telescope.actions')
  local line
  if index then
    -- While fuzzy results move, honor the entry that the visitor actually saw.
    local entry = picker.finder.results[index]
    local order = entry and picker.manager:find_entry(entry)
    line = order and picker:get_row(order)
  else line = result_row(picker, row, col) end
  if line then
    -- The pointer has previewed the result on its way, so its press opens it.
    picker:set_selection(line)
    actions.select_default(picker_buffer)
  -- The preview stands for the selected result.
  elseif cell_in(picker.preview_win, row, col) then
    actions.select_default(picker_buffer)
  elseif row == vim.o.lines - vim.o.cmdheight - 1 then
    actions.close(picker_buffer)
    vim.schedule(function()
      api.nvim_input_mouse('left','press','',0,row,col)
      api.nvim_input_mouse('left','release','',0,row,col)
    end)
  -- A press on the frame of the picker is not a press outside it.
  elseif not (cell_in(picker.prompt_win, row, col, 1) or cell_in(picker.results_win, row, col, 1)
      or cell_in(picker.preview_win, row, col, 1)) then
    actions.close(picker_buffer)
  end
end

-- One counted command moves a pane of the picker once, however long the gesture.
local function picker_scroll(row, col, dy)
  local picker = open_picker()
  if not picker or dy == 0 then return end
  -- A menu has no preview window, which would end a list of the two here.
  for _, pane in ipairs({'preview_win', 'results_win'}) do
    local win = picker[pane]
    if cell_in(win, row, col) then
      local rows = dy < 0 and -dy or require('blog.viewport').rows_below(win, dy)
      if rows > 0 then
        api.nvim_win_call(win, function()
          vim.cmd.normal({args={rows .. string.char(dy < 0 and 25 or 5)}, bang=true})
        end)
      end
      -- The list moved under a pointer at rest.
      if win == picker.results_win then M.picker_hover(row, col) end
      return
    end
  end
end

local function preview_match(win, tag, text)
  if not win or not api.nvim_win_is_valid(win) then return end
  if vim.w[win].blog_search_tag ~= tag then
    vim.w[win].blog_search_tag = tag
    require('blog.markdown').reflow_header(win)
  end
  if vim.w[win].blog_search == text then return end
  local old = vim.w[win].blog_search_match
  if old then vim.fn.matchdelete(old, win); vim.w[win].blog_search_match = nil end
  vim.w[win].blog_search = text
  if text ~= '' then
    vim.w[win].blog_search_match = vim.fn.matchadd('TelescopeMatching', [[\V\c]] .. vim.fn.escape(text, [[\]]), 50, -1, {window=win})
  end
end

local function file_previewer()
  return require('telescope.previewers').new_buffer_previewer({
    title='Preview',
    -- A queued Ctrl+P may select a cached result before the previous result's
    -- deferred buffer swap runs. Attach each preview alongside its selection.
    sync_window=true,
    -- The results show bare names. The preview says where its file lives.
    dyn_title=function(_, entry) return home_label .. entry.value end,
    -- Syntax definitions are buffer-local. All Markdown previews share them,
    -- including the fenced languages already compiled while browsing.
    get_buffer_by_name=function(_, entry)
      return entry.value:match('%.md$') and '.md' or entry.value
    end,
    define_preview=function(self, entry, status)
      local buf, win = self.state.bufnr, status.preview_win
      local changed = vim.b[buf].workspace_preview ~= entry.value
      if changed then
        local name = home .. '/' .. entry.value
        local original = vim.fn.bufnr(name)
        local lines
        -- Pictures resolve against the file that this buffer stands for.
        vim.b[buf].workspace_preview = entry.value
        local images = package.loaded['blog.images']
        if images and images.shows(entry.value) then
          -- The picture and its name hang below this line, as in its own buffer.
          lines = {''}
        elseif entry.value:match('^assets/') then
          lines = {vim.fs.basename(entry.value), '', vim.fn.toupper(vim.fn.fnamemodify(name, ':e')) .. ' file'}
        elseif original >= 0 and api.nvim_buf_is_loaded(original) then
          lines = api.nvim_buf_get_lines(original, 0, -1, false)
        else
          local ok, content = pcall(vim.fn.readfile, name)
          lines = ok and content or {'Preview unavailable'}
        end
        api.nvim_buf_set_lines(buf, 0, -1, false, lines)
      end
      -- Telescope owns and wipes previews. Apply the document's native renderer
      -- to its private buffer, leaving the original buffer and cursor untouched.
      api.nvim_win_call(win, function()
        vim.wo.wrap, vim.wo.linebreak = true, true
        if not vim.wo.winhighlight:find('EndOfBuffer:', 1, true) then
          vim.wo.winhighlight = (vim.wo.winhighlight ~= '' and vim.wo.winhighlight .. ',' or '')
            .. 'EndOfBuffer:BlogPickerPreview'
        end
        if entry.value:match('%.md$') then
          if vim.bo[buf].filetype ~= 'markdown' then configure_markdown(buf, entry.value)
          else vim.b[buf].blog_article = articles[entry.value] end
          if changed then api.nvim_win_set_cursor(win, {1, 0}) end
          vim.wo.conceallevel, vim.wo.concealcursor = 2, 'nvc'
          require('blog.markdown').render()
          if vim.b[buf].mkd_scan_tick ~= api.nvim_buf_get_changedtick(buf) then notify('fences', buf) end
        end
      end)
      -- Lay out the pictures of this preview with its text.
      require('blog.markdown').settle()
    end,
  })
end

local function split_file_query(prompt)
  if prompt:sub(1, 1) ~= '#' then return nil, prompt end
  if prompt:sub(2, 2) == '"' then
    local quoted = vim.fn.matchstr(prompt:sub(2), [[^"\%([^"\\]\|\\.\)*"\ze\%(\s\|$\)]])
    local ok, tag = pcall(vim.json.decode, quoted)
    if ok then return tag, vim.trim(prompt:sub(#quoted + 2)) end
    return prompt:sub(2), ''
  end
  return prompt:match('^#(%S*)%s*(.*)$')
end

local function pick(items, title, result_title, opts, choose, files)
  if vim.bo.filetype == 'TelescopePrompt' then return end
  local pickers, finders = require('telescope.pickers'), require('telescope.finders')
  local actions, state = require('telescope.actions'), require('telescope.actions.state')
  local sorter = require('telescope.sorters').get_fuzzy_file()
  local tag, filename
  -- Telescope scores a prompt twice as it opens. Scoring one again keeps the
  -- selection, which the visitor may have moved in between.
  sorter.start = function(_, prompt)
    local picker = picker_buffer and state.get_current_picker(picker_buffer)
    if picker then picker.selection_strategy = prompt == picker_scored and 'follow' or 'reset' end
    if not files then return end
    tag, filename = split_file_query(prompt)
    if tag then tag = vim.fn.tolower(tag) end
  end
  if files then
    sorter.filter_function = function(_, _, entry)
      if tag then
        if not entry.value:match('%.md$') then return -1 end
        entry.tags = entry.tags or require('blog.markdown').file_tags(home .. '/' .. entry.value)
        if not next(entry.tags) or (tag ~= '' and not entry.tags[tag]) then return -1 end
      end
      return 0, filename
    end
    local highlight = sorter.highlighter
    sorter.highlighter = function(self, _, display)
      return highlight(self, filename or '', display)
    end
  end
  local requested
  picker_scored, picker_pressed = nil, nil
  -- A fast Enter can arrive before Telescope's asynchronous scoring pass.
  -- Select the native result only when it belongs to the current prompt.
  sorter.finish = function(_, prompt)
    picker_scored = prompt
    local picker = picker_buffer and state.get_current_picker(picker_buffer)
    if picker then
      picker.default_selection_index = nil
      if files then preview_match(picker.preview_win, tag, filename or '') end
    end
    if requested == prompt then
      requested = nil
      vim.schedule(function()
        if picker_buffer and api.nvim_buf_is_valid(picker_buffer) then actions.select_default(picker_buffer) end
      end)
    end
    local pressed = picker_pressed
    picker_pressed = nil
    if pressed then
      vim.schedule(function() M.picker_press(pressed[1], pressed[2], pressed[3]) end)
    end
  end
  -- Telescope reads this from its defaults, not from the picker.
  require('telescope.config').values.dynamic_preview_title = true
  pickers.new(opts, {
    prompt_title = title, results_title = result_title, sorting_strategy = 'ascending',
    layout_strategy = files and 'horizontal' or 'center',
    previewer = files and file_previewer() or false, selection_caret = '› ', prompt_prefix = '/ ',
    finder = finders.new_table({results = items, entry_maker = files and function(path)
      return {value=path, ordinal=path, display=vim.fs.basename(path)}
    end or nil}), sorter = sorter, debounce = 0,
    attach_mappings = function(buf, map)
      picker_buffer = buf
      M.sync_width()
      notify('picker', 'opening', buf)
      api.nvim_create_autocmd('InsertEnter', {buffer=buf,once=true,callback=function()
        notify('picker', 'ready', buf)
      end})
      api.nvim_create_autocmd('BufWipeout', {buffer=buf,once=true,callback=function()
        picker_buffer = nil
        -- Telescope may preview the open article. Invalidate the source row
        -- after its windows close so the reader conceals the front matter again.
        M.sync_width()
        vim.schedule(function()
          local win = content_win()
          if win then api.nvim__redraw({win=win, range={0,1}, flush=true}) end
        end)
        notify('picker', 'closed', buf)
      end})
      actions.select_default:replace(function()
        local prompt = state.get_current_picker(buf):_get_prompt()
        if picker_scored ~= prompt then requested = prompt; return end
        local entry = state.get_selected_entry()
        if entry then actions.close(buf); choose(entry.value, entry.index) end
      end)
      map('i', '<Esc>', actions.close)
      return true
    end,
  }):find()
  return true
end

function M.directory_up()
  if directory_path then M.reveal_directory(vim.fs.dirname(directory_path)) end
end

function M.reveal_directory(path)
  if not path or path == '' or path == '.' then M.open('README.md'); return true end
  if changing_directory then queued_path = {path .. '/'}; return true end
  local name = path == '' and home or home .. '/' .. path
  if vim.fn.isdirectory(name) ~= 1 then return false end
  close_margins()
  if directory_path == path and tree.is_visible() then tree.focus(); return true end
  changing_directory, directory_path = true, path
  -- The listing replaces the document, its header and the explorer together.
  require('blog.markdown').compose(function()
    if tree.is_visible() then tree.close() end
    focus_document()
    tree.open({path=name, current_window=true})
    api.nvim_win_set_cursor(tree.winid(), {1, 0})
  end)
  active_path = path .. '/'
  notify('open', active_path)
  vim.cmd('redrawstatus')
  finish_navigation()
  return true
end

-- The headings of the document, indented by depth. Choosing one moves there.
function M.find_sections()
  local win = content_win()
  local buf = win and api.nvim_win_get_buf(win)
  if not buf or vim.bo[buf].filetype ~= 'markdown' then return false end
  local sections = require('blog.markdown').sections(buf)
  if #sections == 0 then M.echo('This document has no sections.'); return false end
  local items = section_labels(sections)
  local path = vim.b[buf].workspace_page or M.homepath(api.nvim_buf_get_name(buf))
  return pick(items, 'Jump to a section', 'Sections', {layout_config={width=0.78,height=0.65}}, function(_, index)
    local fragment = '#' .. sections[index].id
    -- A published page keeps the section in its address.
    if path and (vim.b[buf].workspace_page or published[path]) then notify('link', fragment)
    else M.jump_to_heading(fragment) end
  end)
end

local function source_actions(items, path, directory)
  if not published[path] then return end
  if not directory then items[#items+1] = 'Download Source' end
  items[#items+1] = 'View Source on GitHub'
end

local function pick_action(items, title, result_title, choose)
  local normal = api.nvim_get_mode().mode == 'n'
  return pick(items, title, result_title, {
    -- Telescope's center layout adds a prompt row and three border rows.
    layout_config={width={0.76, max=44}, height=#items + 4},
    get_status_text=function() return '' end,
  }, function(choice)
    -- Closing Telescope's prompt restores the file before leaving Insert mode.
    -- A browser action can return focus and another click to that file immediately.
    if normal and api.nvim_get_mode().mode == 'i' then
      api.nvim_create_autocmd('ModeChanged', {pattern='i:n', once=true, callback=function()
        vim.schedule(function() choose(choice) end)
      end})
    else choose(choice) end
  end)
end

-- What a right click offers away from the explorer: the link under the
-- pointer, the selection, then the ways around the workspace.
local function document_menu(link)
  local mode = api.nvim_get_mode().mode
  local visual = mode:match('^[vV\22]') ~= nil
  local win = content_win()
  if picker_buffer or not win or (mode ~= 'n' and not visual) then return false end
  local buf = api.nvim_win_get_buf(win)
  local markdown = vim.bo[buf].filetype == 'markdown'
  local path = not directory_path and (vim.b[buf].workspace_page or M.homepath(api.nvim_buf_get_name(buf)))
  local selection = visual and table.concat(
    vim.fn.getregion(vim.fn.getpos('v'), vim.fn.getpos('.'), {type=mode}), '\n')
  local items = {}
  if link and link ~= '' and markdown then
    vim.list_extend(items, {'Open Link', 'Open Link in New Tab', 'Copy Link Address'})
  end
  if selection then items[#items+1] = 'Copy Selection' end
  items[#items+1] = 'Find a File'
  if markdown and #require('blog.markdown').sections(buf) > 0 then items[#items+1] = 'Jump to a Section' end
  vim.list_extend(items, {'Toggle the Explorer', 'Go Back'})
  source_actions(items, path, false)
  items[#items+1] = 'Open Compatibility View'
  -- The menu takes the keyboard, which ends a selection.
  if visual then vim.cmd.normal({args={'\27'}, bang=true}) end
  return pick_action(items, path and path ~= '' and vim.fs.basename(path) or home_label, 'Actions',
    function(choice)
      if choice == 'Open Link' then M.follow_link(link)
      elseif choice == 'Open Link in New Tab' then M.follow_link(link, true)
      elseif choice == 'Copy Link Address' then notify('link_copy', link)
      elseif choice == 'Copy Selection' then notify('yank', selection)
      -- Let this menu close before the next picker opens.
      elseif choice == 'Find a File' then vim.schedule(M.find_files)
      elseif choice == 'Jump to a Section' then vim.schedule(M.find_sections)
      elseif choice == 'Toggle the Explorer' then M.toggle_tree()
      elseif choice == 'Go Back' then notify('back')
      elseif choice == 'Download Source' then notify('download', path)
      elseif choice == 'View Source on GitHub' then notify('source', path, false)
      else notify('reader', false) end
    end)
end

function M.explorer_action(row, col, action, link)
  local win = tree.winid()
  local rect = win and not picker_buffer and vim.fn.getwininfo(win)[1]
  local y, x = rect and row - rect.winrow + 1, rect and col - rect.wincol + 1
  local line = rect and y >= 0 and y < rect.height and x >= 0 and x < rect.width and rect.topline + y
  local node = line and tree_rows[line]
  local root = line == 1
  if not root and not node then return action == 'menu' and document_menu(link or '') end
  local path = root and (directory_path or '') or M.homepath(node.absolute_path)
  local directory = root or node.type == 'directory'
  if action == 'open' then
    -- Let Neovim perform its usual hit testing when a floating window is open.
    for _, w in ipairs(api.nvim_tabpage_list_wins(0)) do
      local config = api.nvim_win_get_config(w)
      if config.relative ~= '' and config.mouse then return false end
    end
    if not directory then M.open(path)
    elseif root and directory_path then M.directory_up()
    elseif root then toggle_folders()
    else
      api.nvim_set_current_win(win)
      api.nvim_win_set_cursor(win, {line, 0})
      require('nvim-tree.api').node.open.edit(node)
    end
    return true
  end
  if action == 'tab' then notify('file_tab', path, directory); return true end
  if action ~= 'menu' then return false end
  api.nvim_win_set_cursor(win, {line, 0})
  local primary = 'Open'
  if root then primary = directory_path and 'Open Parent Directory' or (folders_open() and 'Collapse All' or 'Expand All')
  elseif directory then primary = node.open and 'Collapse Folder' or 'Expand Folder' end
  local items = {primary, 'Open in New Tab'}
  source_actions(items, path, directory)
  vim.list_extend(items, {'Copy Link', 'Copy Path'})
  pick_action(items, root and home_label or node.name, 'File Actions', function(choice)
      if choice == primary then
        if root and directory_path then M.directory_up()
        elseif root then toggle_folders()
        elseif directory then require('nvim-tree.api').node.open.edit(node)
        else M.open(path) end
      elseif choice == 'Open in New Tab' then notify('file_tab', path, directory)
      elseif choice == 'Download Source' then notify('download', path)
      elseif choice == 'View Source on GitHub' then notify('source', path, directory)
      else notify('file_copy', path, directory, choice == 'Copy Link' and 'link' or 'path') end
    end)
  return true
end

local function scroll_window(row, col)
  local target
  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    -- Floating-window borders, stacking and click-through use native hit testing.
    local config = api.nvim_win_get_config(win)
    if config.relative ~= '' and config.mouse then return end
    local rect = vim.fn.getwininfo(win)[1]
    local buf = api.nvim_win_get_buf(win)
    local owner = vim.b[buf].blog_header_owner
    if row >= rect.winrow - 1 and row < rect.winrow - 1 + rect.height + (owner and 1 or 0)
      and col >= rect.wincol - 1 and col < rect.wincol - 1 + rect.width then
      if owner then target = owner
      elseif win == margins.left or win == margins.right then target = content_win()
      elseif vim.bo[buf].buftype == '' or vim.bo[buf].filetype == 'NvimTree' then target = win end
    end
  end
  return target
end

local wheel_modes = {n='n', v='x', V='x', ['\22']='x', s='s', S='s', ['\19']='s'}

-- A counted native command updates the target pane once, even for a large
-- trackpad delta. Neovim handles wrapped lines and cursor constraints.
function M.scroll(row, col, dx, dy)
  if picker_buffer then return picker_scroll(row, col, dy) end
  local mode = wheel_modes[api.nvim_get_mode().mode]
  local win = mode and scroll_window(row, col)
  -- A selection belongs to the current window. Let mouse input target other splits.
  if win and (mode == 'n' or win == api.nvim_get_current_win()) and api.nvim_win_call(win, function()
    if dy ~= 0 and vim.fn.maparg(dy < 0 and '<ScrollWheelUp>' or '<ScrollWheelDown>', mode) ~= '' then return false end
    if dx ~= 0 and vim.fn.maparg(dx < 0 and '<ScrollWheelLeft>' or '<ScrollWheelRight>', mode) ~= '' then return false end
    -- CTRL-O executes one Visual command in Select mode. A bare count replaces the selection.
    local prefix = mode == 's' and string.char(15) or ''
    dy = require('blog.viewport').limit_scroll(win, dy)
    if dy ~= 0 then
      -- CTRL-Y / CTRL-E scroll without moving the cursor unless it leaves view.
      vim.cmd.normal({args={prefix .. math.abs(dy) .. string.char(dy < 0 and 25 or 5)}, bang=true})
    end
    if dx ~= 0 and not vim.wo.wrap then
      vim.cmd.normal({args={prefix .. math.abs(dx) .. (dx < 0 and 'zh' or 'zl')}, bang=true})
    end
    return true
  end) then return end
  -- Retarget native mouse input over the header as well, since Neovim can
  -- scroll a non-focusable split when it receives its coordinates.
  local owner = require('blog.markdown').context_owner_at(row, col)
  if owner then
    local doc = vim.fn.getwininfo(owner)[1]
    row = doc.winrow - 1
    col = math.max(doc.wincol - 1, math.min(col, doc.wincol + doc.width - 2))
  end
  local function mouse(count, negative, positive)
    for _ = 1, math.abs(count) do
      api.nvim_input_mouse('wheel', count < 0 and negative or positive, '', 0, row, col)
    end
  end
  mouse(dy, 'up', 'down')
  mouse(dx, 'left', 'right')
end

-- A tree selection can replace the window under the pointer, particularly on
-- phones. Consume the remainder of that gesture so it cannot edit the new file.
local tree_press, header_press = false, false
function M.left_mouse(action, row, col, clicks)
  if action == 'press' then
    local owner = require('blog.markdown').context_owner_at(row, col)
    header_press = owner ~= nil
    if owner then
      tree_press = false
      if api.nvim_get_current_win() ~= owner then api.nvim_set_current_win(owner) end
      return
    end
    if clicks > 1 and tree_press then return end
    -- Expanding a previously unopened directory can yield for WASI readdir.
    -- Consume its release even if that RPC is delivered before the press returns.
    tree_press = api.nvim_get_mode().mode == 'n'
    if tree_press then tree_press = M.explorer_action(row, col, 'open') end
  end
  if not tree_press and not header_press then api.nvim_input_mouse('left', action, '', 0, row, col) end
end

-- The browser's copy command has no key of its own. Yank as y does, so the
-- selection reaches TextYankPost.
function M.copy_selection()
  local mode = api.nvim_get_mode().mode
  if not mode:match('^[vV\22sS\19]') then return end
  -- A printable key replaces a Select-mode selection. CTRL-G makes it Visual.
  vim.cmd.normal({args={(mode:match('^[sS\19]') and '\7' or '') .. 'y'}, bang=true})
end

function M.open_tag_name(name)
  local path = require('blog.markdown').tag_page(name)
  if path then
    M.open(path)
    return false
  end
  return M.find_tag(name)
end

function M.open_tag(id)
  local name = require('blog.markdown').tag_name(id)
  if name then return M.open_tag_name(name) end
  return false
end

function M.find_tag(name)
  local needs_quotes = name:find('%s') or name:sub(1, 1) == '"'
  return M.find_files({default_text='#' .. (needs_quotes and vim.json.encode(name) or name)})
end

function M.find_files(opts)
  if picker_buffer then require('telescope.actions').close(picker_buffer) end
  local files = {}
  local function list(dir)
    local entries = vim.rpcrequest(channel, 'workspace_readdir', home .. '/' .. dir)
    for _, entry in ipairs(entries) do
      local name, kind = entry[1], entry[2]
      local path = dir .. name
      if name:sub(1, 1) ~= '.' then
        if kind == 'directory' then list(path .. '/')
        else table.insert(files, path) end
      end
    end
  end
  list('')
  -- Follow the explorer: the home page, then each folder in its order.
  local function rank(path)
    return home_order[home .. '/' .. path:match('^[^/]+')] or 5
  end
  table.sort(files, function(a, b)
    local dir_a, name_a = a:match('^(.-)([^/]+)$')
    local dir_b, name_b = b:match('^(.-)([^/]+)$')
    if dir_a ~= dir_b then
      local rank_a, rank_b = rank(a), rank(b)
      if rank_a ~= rank_b then return rank_a < rank_b end
      return dir_a < dir_b
    end
    return sort_names(name_a, name_b)
  end)
  -- Say how to open a file when the frame has room for it.
  local hint = 'Enter or click to open'
  local roomy = vim.o.columns >= 80 and math.floor((vim.o.columns * 0.94 - 4) / 2) >= #hint + 6
  return pick(files, 'Find a file', roomy and hint or 'Files', {
    default_text=opts and opts.default_text,
    layout_config={
      width=function(_, cols) return cols < 80 and cols or math.floor(cols * 0.94) end,
      height=0.85, prompt_position='top',
      preview_cutoff=0, preview_width=function(_, width) return math.max(1, math.floor((width-4)/2)) end,
    },
  }, M.open, true)
end

local function buffer_path()
  if directory_path then return directory_path ~= '' and directory_path .. '/' or '' end
  if not content_buffer or not api.nvim_buf_is_valid(content_buffer) then return '[No Name]' end
  return vim.b[content_buffer].workspace_page or M.homepath(api.nvim_buf_get_name(content_buffer)) or '[No Name]'
end

function M.echo(message)
  local text = tostring(message):gsub('[%c]', ' ')
  local width = math.max(1, vim.o.columns - 2)
  if vim.fn.strdisplaywidth(text) > width then
    text = vim.fn.strcharpart(text, 0, width - 1) .. '…'
    while vim.fn.strdisplaywidth(text) > width do
      text = vim.fn.strcharpart(text, 0, vim.fn.strchars(text) - 2) .. '…'
    end
  end
  api.nvim_echo({{text}}, false, {})
end

M.seek = require('blog.viewport').seek

_G.BlogOpenHome = function(_, _, button)
  if button == 'l' then vim.schedule(M.toggle_tree) end
end
_G.BlogPathRoot = function()
  if directory_path then return home_label end
  if content_buffer and api.nvim_buf_is_valid(content_buffer) and vim.startswith(api.nvim_buf_get_name(content_buffer), pages_root) then return pages_root end
  return home_label
end
_G.BlogBufferPath = buffer_path
_G.BlogBufferModified = function()
  return content_buffer and api.nvim_buf_is_valid(content_buffer) and vim.bo[content_buffer].modified and '+' or ''
end

local status_separator = ' │ '
local function status_end(label)
  local padding = vim.o.columns >= 64 and '  ' or ' '
  return '│ ' .. label .. padding
end

_G.BlogDocumentInfo = function()
  if directory_path then return status_end(vim.o.columns >= 64 and 'directory' or 'dir') end
  local win = content_win()
  if not win then return '' end
  local buf = api.nvim_win_get_buf(win)
  local info = vim.bo[buf].filetype
  if vim.o.columns >= 92 and vim.bo[buf].buftype == '' then
    local lines = api.nvim_buf_line_count(buf)
    info = lines .. (lines == 1 and ' line' or ' lines') .. (info == '' and '' or status_separator .. info)
  end
  local article = articles[active_path]
  if article then
    if vim.o.columns >= 92 then info = article.status .. status_separator .. info
    elseif vim.o.columns >= 76 then info = article.status
    elseif vim.o.columns >= 54 then info = article.compact
    else info = article.watch or article.compact end
  end
  local progress = require('blog.viewport').progress(win)
  return (info ~= '' and info .. ' ' or '') .. status_end(string.format('%3d%%', progress))
end

local mode_labels = {
  n='NORMAL', i='INSERT', R='REPLACE', v='VISUAL', V='V-LINE', ['\22']='V-BLOCK',
  s='SELECT', S='S-LINE', ['\19']='S-BLOCK', c='COMMAND', r='PROMPT', t='TERM', ['!']='SHELL',
}

_G.BlogMode = function()
  local label = mode_labels[vim.fn.mode():sub(1, 1)] or 'OTHER'
  if vim.o.columns < 64 then return ' ' .. label:sub(1, 1) .. ' ' end
  local space = 10 - #label
  local left = math.floor(space / 2)
  return string.rep(' ', left) .. label .. string.rep(' ', space - left)
end

local function mode_hl()
  local m = vim.fn.mode():sub(1, 1)
  if m == 'i' or m == 'R' then return 'BlogStatusModeInsert' end
  if m == 'v' or m == 'V' or m == '\22' or m == 's' or m == 'S' or m == '\19' then return 'BlogStatusModeVisual' end
  return 'BlogStatusMode'
end

_G.BlogStatusLine = function()
  local cols = vim.o.columns
  local mode = ''
  if cols >= 30 then
    local width = cols >= 64 and '%10{v:lua.BlogMode()}' or '%3{v:lua.BlogMode()}'
    mode = '%#' .. mode_hl() .. '#' .. width .. '%#BlogStatusSep#│ %*'
  end
  local info = cols >= 30 and ' %#BlogStatusInfo#%{v:lua.BlogDocumentInfo()}%*' or ''
  local root = '%#BlogHomePath#%@v:lua.BlogOpenHome@%{v:lua.BlogPathRoot()}%T%*'
  local path = '%<%{v:lua.BlogBufferPath()}%{v:lua.BlogBufferModified()}'
  return mode .. root .. path .. '%=' .. info
end

function M.update_statusline()
  vim.o.statusline = '%!v:lua.BlogStatusLine()'
end

local function static_page() notify('reader', false) end

local function configure_shortcuts()
  vim.keymap.set('n', '<Space>f', M.find_files, {desc='Find a file'})
  vim.keymap.set('n', '<Space>s', M.find_sections, {desc='Jump to a section'})
  vim.keymap.set('n', '<Space>e', M.toggle_tree, {desc='Toggle the explorer'})
  vim.keymap.set('n', '<Space>b', function() notify('back') end, {desc='Go back'})
  vim.keymap.set('n', '<Space>a', static_page, {desc='Open compatibility view'})
  vim.keymap.set('n', '<Space>z', '<Cmd>suspend<CR>', {desc='Suspend to the guest shell'})
  vim.keymap.set('n', '<Space>', function()
    vim.keymap.del('n', '<Space>')
    local clue = require('mini.clue')
    clue.setup({
      triggers={{mode='n', keys='<Space>'}},
      window={delay=0, config={width='auto'}},
    })
    local explorer = tree.winid()
    if explorer then clue.enable_buf_triggers(api.nvim_win_get_buf(explorer)) end
    api.nvim_feedkeys(' ', 'im', false)
  end, {nowait=true, desc='Show navigation shortcuts'})
end

function M.setup(rpc_channel, attachment_urls, published_paths, article_info)
  channel = rpc_channel
  attachments = attachment_urls or {}
  articles = article_info or {}
  for _, article in pairs(articles) do
    local words = article.words
    article.status = words .. (words == 1 and ' word' or ' words') .. status_separator .. article.minutes .. ' min read'
    article.compact = words .. 'w' .. status_separator .. article.minutes .. 'm read'
    if article.watchMinutes then
      article.status = article.status .. status_separator .. article.watchMinutes .. ' min watch'
      article.compact = article.compact .. status_separator .. article.watchMinutes .. 'm watch'
      article.watch = words .. 'w' .. status_separator .. article.watchMinutes .. 'm watch'
    end
  end
  published[''] = true
  for _, path in ipairs(published_paths or {}) do
    published[path] = true
    for pos in path:gmatch('()/') do published[path:sub(1, pos - 1)] = true end
  end
  configure_wasi()
  configure_appearance()
  M.update_statusline()
  configure_tree()
  vim.cmd('source /nvim/plugins/telescope/plugin/telescope.lua')
  require('telescope.builtin').find_files = M.find_files
  configure_buffers()
  require('blog.viewport').setup(function()
    if not directory_path and not picker_buffer then return content_win(), margins.right end
  end, notify)
  api.nvim_create_autocmd({'WinNew', 'WinClosed', 'BufWinEnter', 'FileType', 'TabEnter'}, {callback=M.sync_width})
  api.nvim_create_autocmd({'InsertEnter','InsertLeave','TextChanged'}, {pattern='*.md', callback=M.sync_width})
  api.nvim_create_autocmd('QuitPre', {callback=function()
    require('blog.viewport').hide_thumb()
    require('blog.markdown').close_context(api.nvim_get_current_win())
    close_margins()
    if tree.is_visible() and not tree.is_tree_buf(0) and #api.nvim_tabpage_list_wins(0) == 2 then tree.close() end
  end})
  api.nvim_create_user_command('FindTag', function(args) M.find_tag((args.args:gsub('^#', ''))) end,
    {nargs='+', desc='Find workspace documents with this tag'})
  api.nvim_create_user_command('Sections', function() M.find_sections() end,
    {desc='Jump to a section of this document'})
  api.nvim_create_user_command('Directory', function() notify('reader', true) end,
    {desc='Browse the directory in the static site'})
  for _, command in ipairs({'Reader', 'Apache'}) do
    api.nvim_create_user_command(command, static_page, {desc='Read the current page in the static site'})
  end
  configure_shortcuts()
  vim.keymap.set('n', '<leader>ff', M.find_files, {desc='Find workspace file'})
  api.nvim_create_autocmd('VimResized', {callback=function()
    require('blog.markdown').compose(function() M.layout(false) end)
  end})
end

return M
