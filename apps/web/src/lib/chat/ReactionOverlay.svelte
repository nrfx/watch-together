<script lang="ts">
  import type { Reaction } from '@watch-together/shared';
  import type { RoomSocket } from '../socket/roomSocket';

  let { socket }: { socket: RoomSocket | null } = $props();
  let bursts = $state<{ id: number; emoji: Reaction }[]>([]);
  let next = 0;

  $effect(() => {
    const current = socket;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    function show(emoji: Reaction) {
      const id = ++next;
      bursts = [...bursts.slice(-19), { id, emoji }];
      const timer = setTimeout(() => {
        bursts = bursts.filter(item => item.id !== id);
        timers.delete(timer);
      }, 2100);
      timers.add(timer);
    }
    current?.on('reaction:burst', show);
    return () => {
      current?.off('reaction:burst', show);
      timers.forEach(timer => clearTimeout(timer));
    };
  });
</script>

<div class="pointer-events-none absolute inset-0 z-10 overflow-hidden" aria-hidden="true">
  {#each bursts as burst (burst.id)}
    <span data-testid="reaction-burst" class="burst" style:left={15 + (burst.id * 31) % 70 + '%'}>{burst.emoji}</span>
  {/each}
</div>

<style>
  .burst {
    position: absolute;
    bottom: 20%;
    font-size: clamp(2rem, 4vw, 3.4rem);
    filter: drop-shadow(0 2px 6px #0007);
    animation: rise 2s both;
  }
  @keyframes rise {
    0% { opacity: 0; transform: scale(.65); }
    15% { opacity: 1; transform: translateY(-.4em) scale(1.15); }
    70% { opacity: 1; }
    100% { opacity: 0; transform: translate(12px, -3.2em); }
  }
  @media (prefers-reduced-motion: reduce) {
    .burst { animation: none; }
  }
</style>
