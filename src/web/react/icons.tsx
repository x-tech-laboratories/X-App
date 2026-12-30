// Icons drawn as Halon asks: Google's Material Symbols, Rounded and outlined, so every icon has the same weight, in the
// text's colour. Each is a component like any SVG icon, so an app can also pass its own, such as a Lucide icon.

import type { ComponentType, CSSProperties, SVGProps } from "react";
import { cx } from "../dom.ts";
import { material_paths } from "./material_paths.ts";

// ── Icon ─────────────────────────────────────────────────────────────────────

export type IconGlyphProps = SVGProps<SVGSVGElement> & { size?: number | string };

// Any of the glyphs below, or another SVG icon component the app brings itself, such as one from Lucide.
export type IconGlyph = ComponentType<IconGlyphProps>;

// A Material Symbols icon by its name in the set, its outline drawn as a shape in the text's colour; its paths are written by
// scripts/material_icons.mjs.
function material(name: string): IconGlyph {
  const path = material_paths[name];
  if (path === undefined) throw new Error(`Run scripts/material_icons.mjs: no path for the Material Symbols icon ${name}`);
  return function MaterialIcon({ size, className, ...rest }: IconGlyphProps) {
    return (
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -960 960 960" width={size ?? 24} height={size ?? 24} fill="currentColor" className={cx(className, "filled")} {...rest}>
        <path d={path} />
      </svg>
    );
  };
}

export type IconSize = "small" | "large";

interface IconProps {
  icon: IconGlyph;
  // Said by a screen reader; without it the icon is decoration beside words that say the same.
  label?: string;
  // Small for menus, rows, toolbars and close buttons, large for a navigation rail and floating actions.
  size?: IconSize;
  // Turns while work is under way, such as a sync.
  spinning?: boolean;
  className?: string;
}

const large_size: CSSProperties = { width: "var(--icon-size-large)", height: "var(--icon-size-large)" };

export function Icon({ icon: Glyph, label, size = "small", spinning = false, className }: IconProps) {
  const naming = label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" as const };
  return (
    <Glyph
      className={cx("line-icon", spinning && "spinning", className)}
      style={size === "large" ? large_size : undefined}
      focusable="false"
      {...naming}
    />
  );
}

// ── Playing media ────────────────────────────────────────────────────────────

export const PlayIcon = material("play_arrow");
export const PauseIcon = material("pause");
export const StopIcon = material("stop");
export const PreviousIcon = material("skip_previous");
export const NextIcon = material("skip_next");
export const RewindIcon = material("fast_rewind");
export const FastForwardIcon = material("fast_forward");
export const ShuffleIcon = material("shuffle");
export const RepeatIcon = material("repeat");
export const RepeatOneIcon = material("repeat_one");
export const VolumeOffIcon = material("volume_mute");
export const VolumeLowIcon = material("volume_down");
export const VolumeHighIcon = material("volume_up");
export const MuteIcon = material("volume_off");
export const QueueIcon = material("queue_music");
export const MusicIcon = material("music_note");
export const AlbumIcon = material("album");
export const ArtistIcon = material("mic");
export const PlaylistIcon = material("playlist_play");

// ── Actions ──────────────────────────────────────────────────────────────────

export const AddIcon = material("add");
export const RemoveIcon = material("remove");
export const CloseIcon = material("close");
export const DeleteIcon = material("delete");
export const EditIcon = material("edit");
export const SearchIcon = material("search");
export const FilterIcon = material("filter_alt");
export const SortIcon = material("swap_vert");
export const SettingsIcon = material("settings");
export const RefreshIcon = material("refresh");
export const UndoIcon = material("undo");
export const RedoIcon = material("redo");
export const CopyIcon = material("content_copy");
export const DownloadIcon = material("download");
export const UploadIcon = material("upload");
export const SaveIcon = material("save");
export const ExternalLinkIcon = material("open_in_new");
export const LinkIcon = material("link");
export const ShowIcon = material("visibility");
export const HideIcon = material("visibility_off");
export const DragIcon = material("drag_indicator");
export const MoveToFolderIcon = material("drive_file_move");
export const SignOutIcon = material("logout");

// ── Moving around ────────────────────────────────────────────────────────────

export const MenuIcon = material("menu");
export const MoreIcon = material("more_vert");
export const HomeIcon = material("home");
export const ChevronLeftIcon = material("chevron_left");
export const ChevronRightIcon = material("chevron_right");
export const ChevronUpIcon = material("keyboard_arrow_up");
export const ChevronDownIcon = material("keyboard_arrow_down");
export const ArrowLeftIcon = material("arrow_back");
export const ArrowRightIcon = material("arrow_forward");
export const ArrowUpIcon = material("arrow_upward");
export const ArrowDownIcon = material("arrow_downward");

// ── States ───────────────────────────────────────────────────────────────────

export const CheckIcon = material("check");
export const WarningIcon = material("warning");
export const ErrorIcon = material("error");
export const InfoIcon = material("info");
export const HelpIcon = material("help");
export const StarIcon = material("star");
export const LockIcon = material("lock");
export const ClockIcon = material("schedule");
export const HistoryIcon = material("history");

// ── Things ───────────────────────────────────────────────────────────────────

export const CalendarIcon = material("calendar_today");
export const CalendarClockIcon = material("calendar_clock");
export const FolderIcon = material("folder");
export const FolderOpenIcon = material("folder_open");
export const AddPhotoIcon = material("add_photo_alternate");
export const FileIcon = material("draft");
export const NotesIcon = material("description");
export const TagIcon = material("sell");
export const UserIcon = material("person");
export const SunIcon = material("light_mode");
export const MoonIcon = material("dark_mode");
export const SystemThemeIcon = material("desktop_windows");
export const StreakIcon = material("local_fire_department");
export const LayersIcon = material("stacks");
export const InboxIcon = material("inbox");
export const TableIcon = material("table");
export const GraphIcon = material("graph_3");
export const ScrollIcon = material("contract");
export const CompassIcon = material("explore");
export const BrainIcon = material("neurology");
export const RobotIcon = material("smart_toy");

// The chevron on everything that folds: pointing down while open, right while folded.
export function FoldIcon({ open }: { open: boolean }) {
  return <Icon icon={open ? ChevronDownIcon : ChevronRightIcon} />;
}
