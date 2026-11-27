import { For } from "solid-js";
import { ArrowDown, ArrowUp, RotateCcw } from "@lucide/solid";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "./ui/accordion";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";
import { Input } from "./ui/input";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./ui/table";

export type Lane = {
  channel: number;
  name: string;
  color: string;
  visible: boolean;
};

export default function ChannelSettings(props: {
  lanes: Lane[];
  update: (channel: number, patch: Partial<Omit<Lane, "channel">>) => void;
  move: (channel: number, direction: number) => void;
  reset: () => void;
}) {
  return (
    <div class="channel-settings min-w-0">
      <Accordion defaultValue={[]} class="min-w-0">
        <AccordionItem value="display">
          <AccordionTrigger>Channel display settings</AccordionTrigger>
          <AccordionContent>
            <div
              role="toolbar"
              aria-label="Channel display actions"
              class="mb-2 flex w-full items-center justify-end gap-2"
            >
              <Button variant="ghost" aria-label="Reset channel display" onClick={props.reset}>
                <RotateCcw aria-hidden="true" class="size-4" />
                Reset channel display
              </Button>
            </div>
            <Table class="channel-table w-full max-w-none">
              <TableHeader>
                <TableRow>
                  <TableHead>Channel</TableHead>
                  <TableHead>Show</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Color</TableHead>
                  <TableHead>Order</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <For each={props.lanes} keyed={false}>
                  {(lane, index) => (
                    <TableRow>
                      <TableCell>
                        <strong class="text-xs">D{lane().channel}</strong>
                      </TableCell>
                      <TableCell>
                        <Switch
                          aria-label={`Show D${lane().channel}`}
                          checked={lane().visible}
                          onCheckedChange={(checked) =>
                            props.update(lane().channel, {
                              visible: checked === true,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          class="h-8 w-full min-w-0"
                          aria-label={`D${lane().channel} name`}
                          value={lane().name}
                          maxlength={8}
                          onInput={(event) =>
                            props.update(lane().channel, {
                              name: event.currentTarget.value,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          class="size-8 min-w-0 cursor-pointer p-0.5"
                          type="color"
                          aria-label={`D${lane().channel} color`}
                          value={lane().color}
                          onInput={(event) =>
                            props.update(lane().channel, {
                              color: event.currentTarget.value,
                            })
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div class="flex gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            class="size-8 shrink-0"
                            aria-label={`Move D${lane().channel} up`}
                            disabled={index === 0}
                            onClick={() => props.move(lane().channel, -1)}
                          >
                            <ArrowUp aria-hidden="true" class="size-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            class="size-8 shrink-0"
                            aria-label={`Move D${lane().channel} down`}
                            disabled={index === props.lanes.length - 1}
                            onClick={() => props.move(lane().channel, 1)}
                          >
                            <ArrowDown aria-hidden="true" class="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </For>
              </TableBody>
            </Table>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
