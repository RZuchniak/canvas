import { useRef, useState } from "react";
import { ChevronDown, House, Plug, Plus, Server } from "lucide-react";
import type { ConnectedInstance } from "../connected-instances";
import { Popover } from "./Popover";
import { WorkspaceAvatar } from "./WorkspaceSwitcher";

export function InstanceSwitcher({
  active,
  local = false,
  instances,
  onLocal,
  onInstance,
  onConnect,
  onServer,
  onHost,
  onHome,
  connectLabel = "Connect to an instance",
}: {
  active?: ConnectedInstance | null;
  local?: boolean;
  instances: ConnectedInstance[];
  onLocal?: () => void;
  onInstance: (instance: ConnectedInstance) => void;
  onConnect: () => void;
  /** Connect to a server by address, for operators of their own instance. */
  onServer?: () => void;
  onHost?: () => void;
  /** Disconnect and return to the start screen. */
  onHome?: () => void;
  connectLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = local
    ? "Personal workspace"
    : active
      ? new URL(active.origin).host
      : "Canvas instances";
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  return (
    <div className="instance-switcher">
      <button
        ref={trigger}
        type="button"
        className="workspace-switch"
        aria-label={`Switch workspace: ${title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <WorkspaceAvatar name={title} id={active?.id ?? "local"} />
        <span>
          {title}
          <small>
            {local
              ? "On this device"
              : active
                ? "Connected instance"
                : "Choose a workspace"}
          </small>
        </span>
        <ChevronDown size={15} />
      </button>
      <Popover
        open={open}
        anchor={trigger.current}
        align="start"
        width={Math.max(220, trigger.current?.offsetWidth ?? 0)}
        className="workspace-dropdown instance-dropdown"
        onClose={() => setOpen(false)}
      >
        <button
          type="button"
          role="menuitem"
          className="workspace-option"
          disabled={!onLocal}
          onClick={() => onLocal && choose(onLocal)}
        >
          <WorkspaceAvatar name="Personal workspace" id="local" />
          <span>
            Personal workspace<small>Boards on this device</small>
          </span>
        </button>
        {instances.map((instance) => (
          <button
            type="button"
            key={instance.origin}
            role="menuitem"
            className="workspace-option"
            disabled={
              instance.origin === active?.origin && instance.id === active.id
            }
            title={instance.origin}
            onClick={() => choose(() => onInstance(instance))}
          >
            <WorkspaceAvatar name={instance.origin} id={instance.id} />
            <span>
              {new URL(instance.origin).host}
              <small>Server workspace</small>
            </span>
          </button>
        ))}
        <div className="dropdown-divider" />
        <button type="button" role="menuitem" onClick={() => choose(onConnect)}>
          <Plus size={16} /> {connectLabel}
        </button>
        {onServer && (
          <button
            type="button"
            role="menuitem"
            onClick={() => choose(onServer)}
          >
            <Plug size={16} /> Connect to your own server
          </button>
        )}
        {onHost && (
          <button type="button" role="menuitem" onClick={() => choose(onHost)}>
            <Server size={16} /> Host a workspace
          </button>
        )}
        {onHome && (
          <button type="button" role="menuitem" onClick={() => choose(onHome)}>
            <House size={16} /> Start page
          </button>
        )}
      </Popover>
    </div>
  );
}
