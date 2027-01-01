# Input is pkgin avail. Both the closure probe and installer need the
# complete package name for the active architecture and quarterly catalog.
$1 ~ /^nodejs-22[.][0-9.]+(nb[0-9]+)?$/ { pkg = $1; matches++ }
END {
  if (matches != 1) {
    print "guest: expected one pkgsrc Node 22 package, found " matches + 0 > "/dev/stderr"
    exit 1
  }
  print pkg
}
