<script setup lang="ts">
import { ArrowUpRight, CalendarDays, MapPin, Users } from '@lucide/vue';
import { defineComponent, h, type PropType } from 'vue';
import type { ViewRef } from 'vue-fate';
import { useView } from 'vue-fate';
import { EventAttendeeView, EventView, UserView } from '../fateViews.ts';
import formatLabel from '../lib/formatLabel.ts';

const props = defineProps<{
  event: ViewRef<'Event'>;
}>();

const event = useView(EventView, () => props.event);
const host = useView(UserView, () => event.value?.host ?? null);

const intlFormatDateTime = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  month: 'short',
});

const formatDateTime = (date: string) => intlFormatDateTime.format(new Date(date));

const EventAttendeeChip = defineComponent({
  name: 'EventAttendeeChip',
  props: {
    attendee: {
      required: true,
      type: Object as PropType<ViewRef<'EventAttendee'>>,
    },
  },
  setup(props) {
    const attendee = useView(EventAttendeeView, () => props.attendee);
    const user = useView(UserView, () => attendee.value?.user ?? null);

    return () =>
      attendee.value
        ? h(
            Badge,
            { class: 'nkzw-link', variant: 'outline' },
            {
              default: () =>
                `${user.value?.name ?? 'Guest'} · ${formatLabel(attendee.value?.status ?? '')}`,
            },
          )
        : null;
  },
});
</script>

<template>
  <article class="nkzw-card" v-if="event" :key="event.id">
    <div class="nkzw-stack" data-nkzw-gap="12">
      <div class="nkzw-row nkzw-between" data-nkzw-gap="12">
        <div>
          <h4>{{ event.name }}</h4>
          <p class="muted">{{ event.description }}</p>
        </div>
        <span class="nkzw-badge">{{ formatLabel(event.type) }}</span>
      </div>
      <div class="nkzw-row" data-nkzw-gap="8">
        <CalendarDays class="muted" :size="14" />
        <span> {{ formatDateTime(event.startAt) }} -> {{ formatDateTime(event.endAt) }} </span>
      </div>
      <div class="nkzw-row" data-nkzw-gap="8">
        <MapPin class="muted" :size="14" />
        <span>{{ event.location }}</span>
      </div>
      <div class="nkzw-row" data-nkzw-gap="8">
        <Users class="muted" :size="14" />
        <span>
          {{ event.attendingCount ?? event.attendees?.items?.length ?? 0 }} attending · capacity
          {{ event.capacity }}
        </span>
      </div>
      <div class="nkzw-row" data-nkzw-gap="8">
        <ArrowUpRight class="muted" :size="14" />
        <span>Hosted by {{ host?.name ?? 'Unknown' }}</span>
      </div>
      <div v-if="event.topics?.length" class="nkzw-row" data-nkzw-gap="8">
        <span class="nkzw-badge" v-for="topic in event.topics" :key="topic">
          {{ topic }}
        </span>
      </div>
      <div v-if="event.attendees?.items?.length" class="nkzw-stack" data-nkzw-gap="8">
        <span class="muted">Community RSVPs</span>
        <div class="nkzw-row" data-nkzw-gap="8">
          <EventAttendeeChip
            v-for="{ node } in event.attendees.items.slice(0, 4)"
            :key="node.id"
            :attendee="node"
          />
        </div>
      </div>
      <a v-if="event.livestreamUrl" :href="event.livestreamUrl" rel="noreferrer" target="_blank">
        Join livestream
      </a>
    </div>
  </article>
</template>
