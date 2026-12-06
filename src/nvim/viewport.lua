local M = {}
local api = vim.api
local owner, publish, queue
local cache, last
local thumb

local function height(win, opts)
  return api.nvim_win_text_height(win, opts).all
end

local function fade_rows(info)
  return math.min(4, info.height - 1)
end

-- Cache the full rendered height and count only the lines crossed by a scroll.
-- Neovim includes wrapped text and virtual rows in the same coordinate system.
local function measure(win)
  local buf = api.nvim_win_get_buf(win)
  local info = vim.fn.getwininfo(win)[1]
  local view = api.nvim_win_call(win, vim.fn.winsaveview)
  local tick = api.nvim_buf_get_changedtick(buf)
  local width = info.width - info.textoff
  if not cache or cache.win ~= win or cache.buf ~= buf or cache.tick ~= tick or cache.width ~= width then
    cache = {win=win, buf=buf, tick=tick, width=width, total=height(win, {}), row=0, before=0}
  end
  local row = view.topline - 1
  if row == 0 then cache.before = 0
  elseif row > cache.row then
    cache.before = cache.before + height(win, {start_row=cache.row, end_row=row-1})
  elseif row < cache.row then
    cache.before = cache.before - height(win, {start_row=row, end_row=cache.row-1})
  end
  cache.row = row
  -- Changing the gutter or buffer can leave a negative skipcol until the
  -- next redraw. There are no skipped display cells in that transient view.
  local partial = height(win, {start_row=row, end_row=row, end_vcol=math.max(0, view.skipcol)})
  local range = math.max(0, cache.total - info.height)
  local offset = math.max(0, cache.before + partial - view.topfill)
  return info, range, offset
end

function M.limit_scroll(win, rows)
  if rows <= 0 or win ~= owner() then return rows end
  local _, range, offset = measure(win)
  return math.min(rows, math.max(0, range - offset))
end

-- The rows that a pane other than the reading window can still scroll down.
function M.rows_below(win, rows)
  local _, range, offset = measure(win)
  return math.min(rows, math.max(0, range - offset))
end

function M.hide_thumb()
  if thumb and api.nvim_win_is_valid(thumb) then api.nvim_win_close(thumb, true) end
  thumb = nil
end

local function draw_thumb(row, col, size)
  local config = {relative='editor', row=row, col=col, width=1, height=size}
  if thumb and api.nvim_win_is_valid(thumb) then
    local pos = api.nvim_win_get_position(thumb)
    if pos[1] ~= row or pos[2] ~= col or api.nvim_win_get_height(thumb) ~= size then
      api.nvim_win_set_config(thumb, config)
    end
    return
  end
  local buf = api.nvim_create_buf(false, true)
  vim.b[buf].blog_scrollbar = true
  vim.bo[buf].bufhidden = 'wipe'
  config.focusable, config.mouse, config.noautocmd = false, false, true
  config.style, config.zindex, config.border = 'minimal', 1, 'none'
  thumb = api.nvim_open_win(buf, false, config)
  vim.wo[thumb].winhighlight = 'Normal:BlogScrollbar,EndOfBuffer:BlogScrollbar'
  -- Blank cells with winblend preserve text underneath on narrow screens.
  vim.wo[thumb].winblend = 30
end

local function update()
  local win, right = owner()
  local state = {top=0, height=0, lines=vim.o.lines, fraction=1, visible=1,
    thumbRows=0, endColumn=0, columns=vim.o.columns}
  if win and api.nvim_win_get_tabpage(win) == api.nvim_get_current_tabpage() then
    local info, range, offset = measure(win)
    -- Native paging and restored views can put the final line at the top.
    -- Scroll the surplus rows back into view without jumping the cursor to EOF.
    if offset > range and api.nvim_get_mode().mode == 'n' then
      api.nvim_win_call(win, function()
        vim.cmd.normal({args={(offset-range) .. string.char(25)}, bang=true})
      end)
      info, range, offset = measure(win)
    end
    local edge = right and api.nvim_win_is_valid(right) and vim.fn.getwininfo(right)[1] or info
    state.top, state.height = info.winrow-1, info.height
    state.endColumn = edge.wincol-1 + edge.width
    state.fraction = range == 0 and 1 or math.min(1, offset/range)
    state.visible = math.min(1, info.height/math.max(1, cache.total))
    if range > 0 then
      local buf = api.nvim_win_get_buf(win)
      if offset > 0 and vim.bo[buf].filetype == 'markdown' and not vim.b[buf].blog_editing_source then
        state.fade = {column=info.wincol-1, width=info.width, rows=fade_rows(info)}
      end
      state.thumbRows = math.max(1, math.min(info.height-1, math.floor(info.height*state.visible+0.5)))
      local offset_rows = math.floor((info.height-state.thumbRows)*state.fraction+0.5)
      draw_thumb(state.top + offset_rows, state.endColumn-1, state.thumbRows)
    end
    local workspace = package.loaded['blog_workspace']
    if workspace and workspace.update_outline_active then
      workspace.update_outline_active(win, offset, state.fraction)
    end
  end
  if state.thumbRows == 0 then M.hide_thumb() end
  if not last or last.win ~= win or not vim.deep_equal(last.state, state) then
    last = {win=win, state=state}
    publish('viewport', state)
    vim.cmd('redrawstatus')
  end
end

function M.progress(win)
  if not last or last.win ~= win then return 0 end
  if last.state.fraction >= 1 then return 100 end
  return math.floor(last.state.fraction * 100)
end

-- Set the cursor first: moving it after the scroll can discard the offset
-- within a wrapped paragraph at the top of the last screen.
function M.jump_to_row(row)
  local win = api.nvim_get_current_win()
  api.nvim_win_set_cursor(win, {row, 0})
  vim.cmd('normal! zt')
  local info, range, offset = measure(win)
  local target = math.max(0, math.min(range, offset - fade_rows(info)))
  if offset > target then
    vim.cmd.normal({args={(offset - target) .. string.char(25)}, bang=true})
  end
end

function M.seek(fraction)
  local win = owner()
  if not win or type(fraction) ~= 'number' or fraction ~= fraction then return end
  local _, range = measure(win)
  if range == 0 then return end
  api.nvim_win_call(win, function()
    if fraction <= 0 then vim.cmd('normal! gg0zt'); return end
    if fraction >= 1 then vim.cmd('normal! G$zb'); return end
    local offset = math.floor(range * fraction + 0.5)
    local row = api.nvim_win_text_height(win, {max_height=offset+1}).end_row
    api.nvim_win_set_cursor(win, {row+1, 0})
    vim.cmd('normal! 0zt')
    local _, _, here = measure(win)
    local delta = offset - here
    if delta ~= 0 then
      vim.cmd.normal({args={math.abs(delta) .. string.char(delta > 0 and 5 or 25)}, bang=true})
    end
  end)
end

function M.invalidate()
  cache = nil
  if queue then queue() end
end

function M.setup(document_window, notify)
  owner, publish = document_window, notify
  local pending = false
  queue = function()
    if pending then return end
    pending = true
    vim.schedule(function() pending = false; update() end)
  end
  api.nvim_create_autocmd({'WinScrolled', 'TabEnter'}, {callback=queue})
  api.nvim_create_autocmd('TabLeave', {callback=M.hide_thumb})
  api.nvim_create_autocmd({'BufWinEnter','WinEnter','WinClosed','WinResized','VimResized',
    'TextChanged','TextChangedI','InsertEnter','InsertLeave'}, {callback=M.invalidate})
  api.nvim_create_autocmd('OptionSet', {pattern={'wrap','linebreak','conceallevel','number','signcolumn',
    'statuscolumn','foldenable','showbreak','breakindent'}, callback=M.invalidate})
  queue()
end

return M
